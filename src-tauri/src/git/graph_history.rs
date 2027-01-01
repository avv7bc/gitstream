use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Stdio},
    sync::{Arc, Mutex},
};

use super::{graph, query, types::CommitInfo};

pub const PAGE_SIZE: usize = 500;
type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub struct GraphHistory(Mutex<State>);

#[derive(Default)]
struct State {
    request: u64,
    snapshot: Option<Arc<Snapshot>>,
}

struct Snapshot {
    id: u64,
    path: PathBuf,
    fingerprint: String,
    pages: Mutex<Pages>,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Page {
    pub commits: Vec<CommitInfo>,
    pub has_more: bool,
}

struct Pages {
    file: File,
    offsets: Vec<u64>,
    stream: Option<LogStream>,
    lanes: Vec<Option<String>>,
    next_row: Option<CommitInfo>,
    done: bool,
    failed: bool,
}

pub(super) struct LogStream {
    child: Child,
    stdout: BufReader<ChildStdout>,
    remotes: Vec<String>,
    unpushed: HashSet<String>,
    all_unpushed: bool,
    record: Vec<u8>,
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn fingerprint(path: &Path) -> Result<String> {
    let refs = query::run_git(
        path,
        &[
            "for-each-ref",
            "--format=%(refname) %(objectname) %(upstream)",
        ],
    )
    .map_err(error)?;
    let head = query::run_git(path, &["rev-parse", "--verify", "HEAD"]).unwrap_or_default();
    let branch = query::run_git(path, &["symbolic-ref", "-q", "HEAD"]).unwrap_or_default();
    let shallow = query::run_git(path, &["rev-parse", "--git-path", "shallow"])
        .ok()
        .and_then(|p| std::fs::read_to_string(path.join(p.trim_end())).ok())
        .unwrap_or_default();
    let remotes = query::run_git(path, &["remote"]).map_err(error)?;
    Ok(format!("{head}\0{branch}\0{shallow}\0{remotes}\0{refs}"))
}

impl GraphHistory {
    pub fn open(&self, request: u64, path: Option<&Path>) -> Result<Option<u64>> {
        let mut state = self.0.lock().unwrap();
        if request <= state.request {
            return Ok(None);
        }
        state.request = request;
        let Some(path) = path else {
            state.snapshot = None;
            return Ok(None);
        };
        let fingerprint = fingerprint(path)?;
        if let Some(snapshot) = &state.snapshot {
            if snapshot.path == path
                && snapshot.fingerprint == fingerprint
                && !snapshot.pages.lock().unwrap().failed
            {
                return Ok(Some(snapshot.id));
            }
        }
        state.snapshot = Some(Arc::new(Snapshot {
            id: request,
            path: path.into(),
            fingerprint,
            pages: Mutex::new(Pages {
                file: tempfile::tempfile().map_err(error)?,
                offsets: vec![0],
                stream: None,
                lanes: Vec::new(),
                next_row: None,
                done: false,
                failed: false,
            }),
        }));
        Ok(Some(request))
    }

    pub fn search_snapshot(&self, id: u64) -> Option<(PathBuf, String)> {
        let state = self.0.lock().unwrap();
        let snapshot = state.snapshot.as_ref().filter(|s| s.id == id)?;
        Some((snapshot.path.clone(), snapshot.fingerprint.clone()))
    }

    pub fn page(&self, id: u64, offset: usize) -> Result<Page> {
        if !offset.is_multiple_of(PAGE_SIZE) {
            return Err("Invalid graph page offset".into());
        }
        let snapshot = self
            .0
            .lock()
            .unwrap()
            .snapshot
            .as_ref()
            .filter(|s| s.id == id)
            .cloned()
            .ok_or("Graph history changed")?;
        let mut pages = snapshot.pages.lock().unwrap();
        if pages.failed {
            return Err("Graph history must be refreshed".into());
        }
        let index = offset / PAGE_SIZE;
        let next = pages.offsets.len() - 1;
        if index < next {
            return pages.cached(index);
        }
        if index != next || pages.done {
            return Err("Invalid graph page offset".into());
        }
        let result = pages.read(&snapshot);
        if result.is_err() {
            pages.failed = true;
            pages.stream = None;
        }
        result
    }
}

impl Pages {
    fn cached(&mut self, index: usize) -> Result<Page> {
        let start = self.offsets[index];
        let size = self.offsets[index + 1] - start;
        self.file.seek(SeekFrom::Start(start)).map_err(error)?;
        serde_json::from_reader(BufReader::new((&mut self.file).take(size))).map_err(error)
    }

    fn read(&mut self, snapshot: &Snapshot) -> Result<Page> {
        if self.offsets.len() == 1 {
            self.stream = LogStream::open(&snapshot.path, &snapshot.fingerprint)?;
        }
        let mut commits = Vec::with_capacity(PAGE_SIZE);
        if let Some(row) = self.next_row.take() {
            commits.push(row);
        }
        if let Some(stream) = &mut self.stream {
            while commits.len() < PAGE_SIZE {
                let Some(row) = stream.next()? else { break };
                commits.push(row);
            }
            if commits.len() == PAGE_SIZE {
                self.next_row = stream.next()?;
            }
        }
        self.done = self.next_row.is_none();
        if self.done {
            if let Some(stream) = self.stream.take() {
                stream.finish()?;
            }
        }
        graph::extend_lanes(&mut commits, &mut self.lanes);
        let page = Page {
            commits,
            has_more: !self.done,
        };
        let end = *self.offsets.last().unwrap();
        self.file.seek(SeekFrom::Start(end)).map_err(error)?;
        serde_json::to_writer(&mut self.file, &page).map_err(error)?;
        self.offsets
            .push(self.file.stream_position().map_err(error)?);
        Ok(page)
    }
}

impl LogStream {
    fn open(path: &Path, fingerprint: &str) -> Result<Option<Self>> {
        if query::run_git(path, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
            return Ok(None);
        }
        let remotes = query::remotes(path).map_err(error)?;
        let all_unpushed = !fingerprint
            .lines()
            .any(|line| line.starts_with("refs/remotes/"))
            && query::run_git(path, &["symbolic-ref", "-q", "HEAD"]).is_ok();
        let unpushed = if all_unpushed {
            HashSet::new()
        } else {
            query::unpushed_set(path)
        };
        Self::start(
            path,
            query::graph_log_args(path),
            Stdio::null(),
            remotes,
            unpushed,
            all_unpushed,
        )
        .map(Some)
    }

    pub(super) fn search(path: &Path) -> Result<Self> {
        // Поиск включает также историю, доступную только через теги и удалённые ветки.
        let mut args = vec!["log", "--topo-order", "--branches", "--remotes", "--tags"];
        if query::run_git(path, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok() {
            args.push("HEAD");
        }
        Self::start(
            path,
            args,
            Stdio::null(),
            query::remotes(path).map_err(error)?,
            HashSet::new(),
            false,
        )
    }

    pub(super) fn revisions(path: &Path, flags: &[&str], revisions: &[String]) -> Result<Self> {
        // У репозитория могут быть тысячи веток и тегов, больше лимита аргументов ОС.
        let mut input = tempfile::tempfile().map_err(error)?;
        input
            .write_all(revisions.join("\n").as_bytes())
            .map_err(error)?;
        input.rewind().map_err(error)?;
        let mut args = vec!["log", "--stdin"];
        args.extend_from_slice(flags);
        Self::start(
            path,
            args,
            input.into(),
            query::remotes(path).map_err(error)?,
            HashSet::new(),
            false,
        )
    }

    fn start<S: AsRef<std::ffi::OsStr>>(
        path: &Path,
        args: Vec<S>,
        input: Stdio,
        remotes: Vec<String>,
        unpushed: HashSet<String>,
        all_unpushed: bool,
    ) -> Result<Self> {
        let mut child = crate::shell_env::command("git")
            .args(["-c", "core.quotePath=false", "-C"])
            .arg(path)
            .args(args)
            .args(["--no-show-signature", "--no-notes", "-z"])
            .arg(format!(
                "--format=tformat:{}",
                query::LOG_FORMAT.trim_start_matches("%x1e")
            ))
            .arg("--")
            .stdin(input)
            .stdout(Stdio::piped())
            .spawn()
            .map_err(error)?;
        let stdout = BufReader::new(child.stdout.take().expect("piped git stdout"));
        Ok(Self {
            child,
            stdout,
            remotes,
            unpushed,
            all_unpushed,
            record: Vec::new(),
        })
    }

    pub(super) fn finish(mut self) -> Result<()> {
        let status = self.child.wait().map_err(error)?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("git log exited with {status}"))
        }
    }

    pub(super) fn next(&mut self) -> Result<Option<CommitInfo>> {
        self.record.clear();
        // -z terminates the eighth field and permits record separators in commit messages.
        for field in 0..8 {
            if self.stdout.read_until(0, &mut self.record).map_err(error)? == 0 {
                return if field == 0 {
                    Ok(None)
                } else {
                    Err("Truncated git log".into())
                };
            }
        }
        self.record.pop();
        let mut row = query::parse_commit_record(
            &String::from_utf8_lossy(&self.record),
            &self.remotes,
            &self.unpushed,
        )
        .ok_or("Malformed git log")?;
        row.unpushed |= self.all_unpushed;
        Ok(Some(row))
    }
}

impl Drop for LogStream {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn run(repo: &Path, args: &[&str]) -> String {
        query::run_git(repo, args).unwrap()
    }

    fn import(repo: &Path, after_merge: usize) {
        run(repo, &["init", "-q", "-b", "main"]);
        let mut git = crate::shell_env::command("git")
            .arg("-C")
            .arg(repo)
            .args(["fast-import", "--quiet"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = git.stdin.as_mut().unwrap();
        stdin.write_all(
            b"commit refs/heads/main\nmark :1\ncommitter A <a@example.invalid> 1700000000 +0000\ndata 4\nroot\n\n\
              commit refs/heads/topic\nmark :2\ncommitter A <a@example.invalid> 1700000001 +0000\ndata 4\nside\nfrom :1\n\n\
              commit refs/heads/main\nmark :3\ncommitter A <a@example.invalid> 1700000002 +0000\ndata 5\nmerge\nmerge :2\n\n"
        ).unwrap();
        for n in 0..after_merge {
            write!(stdin, "commit refs/heads/main\ncommitter A <a@example.invalid> {} +0000\ndata 4\nnext\n\n",
                1700000003 + n).unwrap();
        }
        drop(git.stdin.take());
        assert!(git.wait().unwrap().success());
    }

    #[test]
    fn ten_pages_have_no_duplicates_and_preserve_lanes_at_merge_boundary() {
        let repo = tempfile::tempdir().unwrap();
        import(repo.path(), 499);
        let first = query::log(repo.path(), 502).unwrap();
        assert_eq!(first[499].parents.len(), 2);

        let history = GraphHistory::default();
        let id = history.open(1, Some(repo.path())).unwrap().unwrap();
        let before = history.page(id, 0).unwrap();
        let after = history.page(id, PAGE_SIZE).unwrap();
        assert_eq!(before.commits.len(), PAGE_SIZE);
        assert!(before.has_more);
        assert!(!after.has_more);
        assert!(after.commits[0]
            .lines
            .iter()
            .any(|line| line.style == "straight"));
        for (row, expected) in before.commits.iter().chain(&after.commits).zip(first) {
            assert_eq!(
                serde_json::to_value(row).unwrap(),
                serde_json::to_value(expected).unwrap()
            );
        }
        assert_eq!(history.open(2, Some(repo.path())).unwrap(), Some(id));
        assert_eq!(
            history.page(id, 0).unwrap().commits[499].oid,
            before.commits[499].oid
        );

        let large = tempfile::tempdir().unwrap();
        import(large.path(), 4998);
        let id = history.open(3, Some(large.path())).unwrap().unwrap();
        let mut seen = HashSet::new();
        for offset in (0..5000).step_by(PAGE_SIZE) {
            let page = history.page(id, offset).unwrap();
            assert!(page.has_more);
            assert_eq!(page.commits.len(), PAGE_SIZE);
            for row in page.commits {
                assert!(seen.insert(row.oid));
            }
        }
        assert_eq!(seen.len(), 5000);
        let tail = history.page(id, 5000).unwrap();
        assert_eq!(tail.commits.len(), 1);
        assert!(!tail.has_more);
    }

    #[test]
    fn fetch_replaces_snapshot_and_ignores_stale_requests() {
        let upstream = tempfile::tempdir().unwrap();
        import(upstream.path(), 0);
        let downstream = tempfile::tempdir().unwrap();
        let local = downstream.path();
        run(
            local,
            &["clone", "-q", upstream.path().to_str().unwrap(), "."],
        );
        let history = GraphHistory::default();
        let id = history.open(1, Some(local)).unwrap().unwrap();
        let first = history.page(id, 0).unwrap();
        assert!(!first.commits[0].unpushed);
        let upstream = upstream.path();
        run(
            upstream,
            &[
                "-c",
                "user.name=Tester",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "incoming",
                "--allow-empty",
            ],
        );
        run(local, &["fetch", "-q", "origin"]);
        let fresh = history.open(3, Some(local)).unwrap().unwrap();
        assert_ne!(id, fresh);
        assert!(history.page(id, 0).is_err());
        assert_eq!(history.open(2, None).unwrap(), None);
        let page = history.page(fresh, 0).unwrap();
        assert_eq!(page.commits[0].message, "incoming");
        assert_eq!(page.commits[1].oid, first.commits[0].oid);
    }
}
