use std::{collections::HashSet, path::Path, process::Stdio};

use serde::Serialize;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::watch,
};

use super::{
    query::{is_full_oid, parse_commit_record, LOG_FORMAT},
    types::CommitInfo,
};
use crate::shell_env::tokio_command;

const PAGE_SIZE: usize = 100;

#[derive(Default)]
pub struct HistorySearch {
    latest: watch::Sender<u64>,
}

#[derive(Default, Serialize)]
pub struct Results {
    commits: Vec<CommitInfo>,
    next_offset: Option<usize>,
    exact: bool,
    ambiguous: bool,
}

impl HistorySearch {
    pub async fn run(
        &self,
        id: u64,
        repo: Option<&Path>,
        query: &str,
        offset: usize,
    ) -> Result<Results, String> {
        self.latest.send_if_modified(|latest| {
            if id <= *latest {
                return false;
            }
            *latest = id;
            true
        });
        let mut latest = self.latest.subscribe();
        let Some(repo) = repo.filter(|_| !query.is_empty() && *latest.borrow() == id) else {
            return Ok(Results::default());
        };
        tokio::select! {
            biased;
            _ = latest.wait_for(|&latest| latest > id) => Ok(Results::default()),
            result = search(repo, query, offset) => result,
        }
    }
}

fn git(repo: &Path) -> tokio::process::Command {
    let mut command = tokio_command("git");
    command.args(["-C"]).arg(repo).kill_on_drop(true);
    command
}

async fn resolve(repo: &Path, revision: &str) -> Result<Option<String>, String> {
    let output = git(repo)
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &format!("{revision}^{{commit}}"),
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    let oid = String::from_utf8_lossy(&output.stdout);
    Ok((output.status.success() && is_full_oid(oid.trim())).then(|| oid.trim().to_owned()))
}

async fn ambiguous_prefix(repo: &Path, query: &str) -> Result<bool, String> {
    if !(4..64).contains(&query.len()) || !query.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(false);
    }
    let output = git(repo)
        .args(["rev-parse", &format!("--disambiguate={query}")])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    Ok(output.status.success()
        && output
            .stdout
            .split(|&b| b == b'\n')
            .filter(|line| !line.is_empty())
            .take(2)
            .count()
            > 1)
}

async fn search(repo: &Path, query: &str, offset: usize) -> Result<Results, String> {
    let revision = resolve(repo, query).await?;
    if revision.is_none() && ambiguous_prefix(repo, query).await? {
        return Ok(Results {
            ambiguous: true,
            ..Results::default()
        });
    }

    let remotes = git(repo)
        .arg("remote")
        .output()
        .await
        .map_err(|e| e.to_string())?;
    let remotes = String::from_utf8_lossy(&remotes.stdout)
        .lines()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let format = format!("--format=tformat:{}", LOG_FORMAT.trim_start_matches("%x1e"));
    let mut command = git(repo);
    command.args([
        "log",
        "--no-show-signature",
        "--no-notes",
        "--topo-order",
        "-z",
        &format,
    ]);
    if let Some(oid) = &revision {
        command.args(["-1", oid]);
    } else {
        command.args(["--branches", "--remotes", "--tags"]);
        if let Some(head) = resolve(repo, "HEAD").await? {
            command.arg(head);
        }
    }
    let mut child = command
        .arg("--")
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdout = BufReader::new(child.stdout.take().expect("piped git stdout"));
    let mut record = Vec::new();
    let mut result = Results {
        exact: revision.is_some(),
        ..Results::default()
    };
    let mut skipped = 0;
    let query = query.to_lowercase();
    let unpushed = HashSet::new();
    // With -z, the final NUL terminates the eighth field and the record.
    'records: loop {
        record.clear();
        for _ in 0..8 {
            if stdout
                .read_until(0, &mut record)
                .await
                .map_err(|e| e.to_string())?
                == 0
            {
                break 'records;
            }
        }
        let Some(commit) = parse_commit_record(
            &String::from_utf8_lossy(&record[..record.len() - 1]),
            &remotes,
            &unpushed,
        ) else {
            continue;
        };
        if !result.exact
            && ![
                &commit.message,
                &commit.author,
                &commit.author_email,
                &commit.oid,
                &commit.date,
            ]
            .into_iter()
            .chain(commit.refs.iter().map(|r| &r.name))
            .any(|value| value.to_lowercase().contains(&query))
        {
            continue;
        }
        if skipped < offset {
            skipped += 1;
        } else if result.commits.len() == PAGE_SIZE {
            result.next_offset = Some(offset + PAGE_SIZE);
            return Ok(result);
        } else {
            result.commits.push(commit);
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("git log exited with {status}"));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, path::PathBuf};

    fn run(repo: &Path, args: &[&str]) -> String {
        super::super::query::run_git(repo, args).unwrap()
    }

    struct Repo(PathBuf);

    impl Repo {
        fn new(tag: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("gitstream_search_{}_{tag}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            run(&path, &["init", "-q", "-b", "main"]);
            Self(path)
        }

        fn history(&self, count: usize) {
            let mut child = std::process::Command::new("git")
                .arg("-C")
                .arg(&self.0)
                .args(["fast-import", "--quiet"])
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            let input = child.stdin.as_mut().unwrap();
            for index in 0..count {
                let message = if index == 0 {
                    "Самый старый коммит"
                } else {
                    "newer entry"
                };
                let name = if index == 0 {
                    "Первый Автор"
                } else {
                    "Other Author"
                };
                write!(input, "commit refs/heads/main\ncommitter {name} <test@example.invalid> {} +0000\ndata {}\n{message}\n\n",
                    1_700_000_000 + index, message.len()).unwrap();
            }
            drop(child.stdin.take());
            assert!(child.wait().unwrap().success());
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn finds_old_commits_by_text_author_and_revision() {
        let fixture = Repo::new("old");
        let repo = &fixture.0;
        fixture.history(501);
        let oldest = run(repo, &["rev-parse", "HEAD~500"]).trim().to_owned();
        run(repo, &["branch", "old-branch", &oldest]);
        run(
            repo,
            &[
                "-c",
                "user.name=Tester",
                "-c",
                "user.email=t@example.invalid",
                "tag",
                "-am",
                "release marker",
                "old-tag",
                &oldest,
            ],
        );
        for query in [
            "СТАРЫЙ КОММИТ",
            "первый автор",
            &oldest,
            &oldest[..12],
            "old-branch",
            "old-tag",
            "HEAD~500",
        ] {
            let result = search(repo, query, 0).await.unwrap();
            assert_eq!(result.commits.len(), 1, "{query}");
            assert_eq!(result.commits[0].oid, oldest, "{query}");
        }
        let first = search(repo, "newer entry", 0).await.unwrap();
        assert_eq!(first.commits.len(), PAGE_SIZE);
        let next = search(repo, "newer entry", first.next_offset.unwrap())
            .await
            .unwrap();
        assert_eq!(next.commits.len(), PAGE_SIZE);
        assert!(next
            .commits
            .iter()
            .all(|row| !first.commits.iter().any(|first| first.oid == row.oid)));
    }

    #[tokio::test]
    async fn searches_remote_only_and_tag_only_history_and_handles_empty_repo() {
        let fixture = Repo::new("refs");
        let repo = &fixture.0;
        assert!(search(repo, "missing", 0).await.unwrap().commits.is_empty());
        fixture.history(2);
        let tip = run(repo, &["rev-parse", "HEAD"]).trim().to_owned();
        run(repo, &["update-ref", "refs/remotes/origin/other", &tip]);
        run(repo, &["update-ref", "refs/heads/main", "HEAD^"]);
        assert_eq!(
            search(repo, "newer entry", 0).await.unwrap().commits[0].oid,
            tip
        );
        run(repo, &["tag", "retained", &tip]);
        run(repo, &["update-ref", "-d", "refs/remotes/origin/other"]);
        assert_eq!(
            search(repo, "newer entry", 0).await.unwrap().commits[0].oid,
            tip
        );
    }

    #[tokio::test]
    async fn reports_an_ambiguous_sha_and_ignores_outdated_requests() {
        let fixture = Repo::new("ambiguity");
        let repo = &fixture.0;
        fixture.history(1024);
        let oids = run(repo, &["rev-list", "HEAD"]);
        let mut prefixes = HashSet::new();
        let prefix = oids
            .lines()
            .map(|oid| &oid[..4])
            .find(|prefix| !prefixes.insert(*prefix))
            .expect("fixture has a shared prefix");
        let results = search(repo, prefix, 0).await.unwrap();
        assert!(results.ambiguous);
        assert!(results.commits.is_empty());

        let state = HistorySearch::default();
        state.run(2, None, "", 0).await.unwrap();
        let stale = state.run(1, Some(repo), "HEAD", 0).await.unwrap();
        assert!(stale.commits.is_empty());
    }
}
