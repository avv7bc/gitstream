mod delta;
mod index;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use serde::Serialize;
use tokio::sync::watch;

use super::{
    query::{is_full_oid, parse_commit_record, LOG_FORMAT},
    types::CommitInfo,
};
use crate::shell_env::tokio_command;

const PAGE_SIZE: usize = 100;

#[derive(Default)]
pub struct HistorySearch {
    latest: watch::Sender<u64>,
    index: index::SearchIndex,
}

#[derive(Default, Serialize)]
pub struct Results {
    commits: Vec<CommitInfo>,
    next_offset: Option<usize>,
    exact: bool,
    ambiguous: bool,
}

impl HistorySearch {
    pub fn new(cache: Option<PathBuf>) -> Self {
        Self {
            index: index::SearchIndex::new(cache),
            ..Self::default()
        }
    }

    pub fn warm(
        &self,
        id: u64,
        snapshot: Option<(PathBuf, String)>,
    ) -> impl std::future::Future<Output = ()> + Send + 'static {
        self.index.warm(id, snapshot)
    }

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
            if let Some(repo) = repo {
                self.index.switch(repo);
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
            result = self.search(repo, query, offset, self.latest.subscribe()) => result,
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

impl HistorySearch {
    async fn search(
        &self,
        repo: &Path,
        query: &str,
        offset: usize,
        latest: watch::Receiver<u64>,
    ) -> Result<Results, String> {
        // Следующие страницы относятся к уже выбранному снимку. Для ревизий страниц нет.
        if offset > 0 {
            return self.index.page(repo, query, offset, latest).await;
        }
        let revision = resolve(repo, query).await?;
        if revision.is_none() && ambiguous_prefix(repo, query).await? {
            return Ok(Results {
                ambiguous: true,
                ..Results::default()
            });
        }

        let Some(oid) = revision else {
            return self.index.page(repo, query, offset, latest).await;
        };

        // Переход к конкретной ревизии работает и до построения индекса.
        let remotes = git(repo)
            .arg("remote")
            .output()
            .await
            .map_err(|e| e.to_string())?;
        let remotes = String::from_utf8_lossy(&remotes.stdout)
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let output = git(repo)
            .args([
                "log",
                "-1",
                "--no-show-signature",
                "--no-notes",
                "-z",
                &format!("--format=tformat:{}", LOG_FORMAT.trim_start_matches("%x1e")),
                &oid,
                "--",
            ])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(format!("git log exited with {}", output.status));
        }
        let record = output
            .stdout
            .strip_suffix(&[0])
            .ok_or("Truncated git log")?;
        let commit =
            parse_commit_record(&String::from_utf8_lossy(record), &remotes, &HashSet::new())
                .ok_or("Malformed git log")?;
        Ok(Results {
            commits: vec![commit],
            exact: true,
            ..Results::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, process::Stdio};

    async fn search(repo: &Path, query: &str, offset: usize) -> Result<Results, String> {
        HistorySearch::default()
            .run(1, Some(repo), query, offset)
            .await
    }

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

    #[tokio::test]
    async fn index_reuses_pages_and_survives_restart_and_ref_changes() {
        let fixture = Repo::new("index");
        let repo = &fixture.0;
        fixture.history(501);
        let dir = tempfile::tempdir().unwrap();
        let state = HistorySearch::new(Some(dir.path().into()));
        let mut ids = HashSet::new();
        for n in 0..5 {
            let page = state
                .run(n + 1, Some(repo), "newer entry", n as usize * PAGE_SIZE)
                .await
                .unwrap();
            assert_eq!(page.commits.len(), PAGE_SIZE);
            assert!(page.commits.iter().all(|c| ids.insert(c.oid.clone())));
            assert_eq!(page.next_offset.is_some(), n < 4);
        }
        let first = state.run(6, Some(repo), "СТАРЫЙ", 0).await.unwrap();
        assert_eq!(first.commits.len(), 1);
        assert_eq!(state.index.stats(), (1, 501));
        drop(state);
        let state = HistorySearch::new(Some(dir.path().into()));
        for (i, term) in [
            "ПЕ",
            "@example.",
            "2023-",
            "новый OR ",
            r#""quoted""#,
            "e",
            "%_",
        ]
        .iter()
        .enumerate()
        {
            let page = state.run(i as u64 + 1, Some(repo), term, 0).await.unwrap();
            assert_eq!(page.commits.is_empty(), matches!(i, 3 | 4 | 6), "{term}");
        }
        assert_eq!(state.index.stats(), (0, 0));
        run(repo, &["tag", "my-tag-marker", "HEAD~500"]);
        let page = state.run(20, Some(repo), "tag-mark", 0).await.unwrap();
        assert_eq!(page.commits[0].oid, first.commits[0].oid);
        assert_eq!(state.index.stats(), (0, 1));
        run(repo, &["tag", "-d", "my-tag-marker"]);
        run(repo, &["update-ref", "refs/heads/main", "HEAD~500"]);
        assert!(state
            .run(21, Some(repo), "newer entry", 0)
            .await
            .unwrap()
            .commits
            .is_empty());
        assert!(state
            .run(22, Some(repo), "tag-mark", 0)
            .await
            .unwrap()
            .commits
            .is_empty());
    }
    #[tokio::test]
    async fn damaged_cache_falls_back_to_a_temporary_index() {
        let fixture = Repo::new("corrupt");
        fixture.history(2);
        let dir = tempfile::tempdir().unwrap();
        let state = HistorySearch::new(Some(dir.path().into()));
        state.run(1, Some(&fixture.0), "newer", 0).await.unwrap();
        drop(state);
        let file = std::fs::read_dir(dir.path().join("history-v1"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        std::fs::write(file, b"broken cache").unwrap();
        let state = HistorySearch::new(Some(dir.path().into()));
        let page = state.run(2, Some(&fixture.0), "newer", 0).await.unwrap();
        assert_eq!(page.commits.len(), 1);
    }

    #[tokio::test]
    async fn warm_index_applies_only_reachable_deltas() {
        let fixture = Repo::new("delta");
        fixture.history(501);
        let path = &fixture.0;
        let state = HistorySearch::default();
        let snapshot = || {
            Some((
                path.clone(),
                crate::git::graph_history::fingerprint(path).unwrap(),
            ))
        };
        state.warm(1, snapshot()).await;
        assert_eq!(state.index.stats(), (1, 501));
        let old = run(path, &["rev-parse", "HEAD"]);
        run(
            path,
            &[
                "-c",
                "user.name=A",
                "-c",
                "user.email=a@example.invalid",
                "commit",
                "-qm",
                "latest marker",
                "--allow-empty",
            ],
        );
        let tip = run(path, &["rev-parse", "HEAD"]);
        for (i, needle) in ["latest marker", "main"].iter().enumerate() {
            state.warm(2 + i as u64, snapshot()).await;
            let page = state
                .run(i as u64 + 1, Some(path), needle, 0)
                .await
                .unwrap();
            assert_eq!(page.commits[0].oid, tip.trim());
        }
        assert_eq!(state.index.stats(), (1, 503));
        run(
            path,
            &["update-ref", "refs/remotes/origin/incoming", tip.trim()],
        );
        run(path, &["update-ref", "refs/heads/main", old.trim()]);
        state.warm(4, snapshot()).await;
        assert_eq!(
            state.run(3, Some(path), "incom", 0).await.unwrap().commits[0].oid,
            tip.trim()
        );
        run(path, &["update-ref", "-d", "refs/remotes/origin/incoming"]);
        state.warm(5, snapshot()).await;
        assert!(state
            .run(4, Some(path), "latest marker", 0)
            .await
            .unwrap()
            .commits
            .is_empty());
        assert_eq!(state.index.stats().0, 1);
    }
}
