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
    pages: Arc<Mutex<Pages>>,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Page {
    pub commits: Vec<CommitInfo>,
    pub has_more: bool,
}

#[derive(Default, serde::Serialize)]
pub struct Window {
    pub commits: Vec<CommitInfo>,
    pub first: Option<CommitInfo>,
    pub selected: Option<CommitInfo>,
    pub head_index: i64,
    pub start: usize,
    pub count: usize,
    pub has_more: bool,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Checkpoint {
    lanes: Vec<Option<String>>,
    ids: Vec<String>,
}

struct Pages {
    file: File,
    offsets: Vec<u64>,
    stream: Option<Topology>,
    lanes: Vec<Option<String>>,
    count: usize,
    head_index: i64,
    first: Option<String>,
    unpushed: Option<HashSet<String>>,
    done: bool,
    failed: bool,
}

struct Topology {
    child: Child,
    lines: std::iter::Peekable<std::io::Lines<BufReader<ChildStdout>>>,
}

impl Drop for Topology {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(super) struct LogStream {
    child: Child,
    stdout: BufReader<ChildStdout>,
    remotes: Vec<String>,
    unpushed: HashSet<String>,
    record: Vec<u8>,
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn fingerprint(path: &Path) -> Result<String> {
    let refs = query::refs_snapshot(path).map_err(error)?;
    let info = query::run_git(
        path,
        &["rev-parse", "--git-path", "shallow", "--verify", "HEAD"],
    )
    .unwrap_or_default();
    let (shallow_path, head) = info.split_once('\n').unwrap_or_default();
    let branch = query::run_git(path, &["symbolic-ref", "-q", "HEAD"]).unwrap_or_default();
    let shallow = std::fs::read_to_string(path.join(shallow_path.trim_end())).unwrap_or_default();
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
        drop(state);
        let fingerprint = fingerprint(path)?;
        let mut state = self.0.lock().unwrap();
        if request != state.request {
            return Ok(None);
        }
        let mut reuse = None;
        if let Some(snapshot) = state.snapshot.as_ref().filter(|s| s.path == path) {
            let valid = !snapshot.pages.try_lock().is_ok_and(|p| p.failed);
            if snapshot.fingerprint == fingerprint && valid {
                return Ok(Some(snapshot.id));
            }
            // Теги не входят в корни графа. Метки перечитаем при материализации окна.
            if valid && same_topology(&snapshot.fingerprint, &fingerprint) {
                reuse = Some(snapshot.pages.clone());
            }
        }
        let pages = match reuse {
            Some(pages) => pages,
            None => Arc::new(Mutex::new(Pages {
                file: tempfile::tempfile().map_err(error)?,
                offsets: vec![0],
                stream: None,
                lanes: Vec::new(),
                count: 0,
                head_index: -1,
                first: None,
                unpushed: None,
                done: false,
                failed: false,
            })),
        };
        state.snapshot = Some(Arc::new(Snapshot {
            id: request,
            path: path.into(),
            fingerprint,
            pages,
        }));
        Ok(Some(request))
    }

    pub fn search_snapshot(&self, id: u64) -> Option<(PathBuf, String)> {
        let state = self.0.lock().unwrap();
        let snapshot = state.snapshot.as_ref().filter(|s| s.id == id)?;
        Some((snapshot.path.clone(), snapshot.fingerprint.clone()))
    }

    fn snapshot(&self, id: u64) -> Result<Arc<Snapshot>> {
        self.0
            .lock()
            .unwrap()
            .snapshot
            .as_ref()
            .filter(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "Graph history changed".into())
    }

    pub fn page(&self, id: u64, offset: usize) -> Result<Page> {
        let snapshot = self.snapshot(id)?;
        let mut pages = snapshot.pages.lock().unwrap();
        if !offset.is_multiple_of(PAGE_SIZE) || offset > pages.count {
            return Err("Invalid graph page offset".into());
        }
        pages.ensure(&snapshot, offset + PAGE_SIZE)?;
        let commits = if pages.count == 0 {
            Vec::new()
        } else {
            pages
                .materialize(&snapshot, offset / PAGE_SIZE, 1, None)?
                .commits
        };
        Ok(Page {
            commits,
            has_more: offset + PAGE_SIZE < pages.count || !pages.done,
        })
    }

    pub fn window(
        &self,
        id: u64,
        minimum: usize,
        anchor: usize,
        selected: Option<&str>,
    ) -> Result<Window> {
        let snapshot = self.snapshot(id)?;
        let mut pages = snapshot.pages.lock().unwrap();
        pages.ensure(&snapshot, minimum.max(PAGE_SIZE))?;
        let count = pages.count;
        let index = (anchor.min(count.saturating_sub(1)) / PAGE_SIZE).saturating_sub(1);
        if count == 0 {
            return Ok(Window {
                head_index: -1,
                ..Default::default()
            });
        }
        pages.materialize(&snapshot, index, 3, selected)
    }
}

fn same_topology(old: &str, new: &str) -> bool {
    let (a, refs_a) = old.rsplit_once('\0').unwrap();
    let (b, refs_b) = new.rsplit_once('\0').unwrap();
    let keep = |line: &&str| !line.starts_with("refs/tags/");
    a == b && refs_a.lines().filter(keep).eq(refs_b.lines().filter(keep))
}

impl Pages {
    fn ensure(&mut self, snapshot: &Snapshot, target: usize) -> Result<()> {
        if self.failed {
            return Err("Graph history must be refreshed".into());
        }
        while self.count < target && !self.done {
            if let Err(e) = self.advance(snapshot) {
                self.failed = true;
                self.stream = None;
                return Err(e);
            }
        }
        Ok(())
    }

    fn advance(&mut self, snapshot: &Snapshot) -> Result<()> {
        let mut key = snapshot.fingerprint.splitn(5, '\0');
        let head = key.next().unwrap().trim();
        if head.is_empty() {
            self.done = true;
            return Ok(());
        }
        let symbolic = !key.next().unwrap().is_empty();
        if self.stream.is_none() {
            let refs = key.last().unwrap();
            let args = query::upstream_refs(refs);
            let mut input = tempfile::tempfile().map_err(error)?;
            input.write_all(args.join("\n").as_bytes()).map_err(error)?;
            input.rewind().map_err(error)?;
            let mut child = crate::shell_env::command("git")
                .arg("-C")
                .arg(&snapshot.path)
                .args([
                    "rev-list",
                    "--parents",
                    "--topo-order",
                    "--branches",
                    "HEAD",
                    "--stdin",
                    "--",
                ])
                .stdin(input)
                .stdout(Stdio::piped())
                .spawn()
                .map_err(error)?;
            let lines = BufReader::new(child.stdout.take().unwrap())
                .lines()
                .peekable();
            self.stream = Some(Topology { child, lines });
            if !symbolic || refs.lines().any(|r| r.starts_with("refs/remotes/")) {
                self.unpushed = Some(query::unpushed_set(&snapshot.path));
            }
        }
        let stream = self.stream.as_mut().unwrap();
        let mut checkpoint = Checkpoint {
            lanes: self.lanes.clone(),
            ids: Vec::with_capacity(PAGE_SIZE),
        };
        for line in stream.lines.by_ref().take(PAGE_SIZE) {
            let line = line.map_err(error)?;
            let mut ids = line.split_whitespace();
            let oid = ids.next().ok_or("Malformed rev-list")?;
            if self.count == 0 {
                self.first = Some(oid.to_owned());
            }
            if symbolic && oid == head {
                self.head_index = self.count as i64;
            }
            graph::advance_lanes(&mut self.lanes, oid, ids, None);
            checkpoint.ids.push(oid.to_owned());
            self.count += 1;
        }
        self.done = stream.lines.peek().is_none();
        if self.done {
            let status = self.stream.take().unwrap().child.wait().map_err(error)?;
            if !status.success() {
                return Err(format!("git rev-list exited with {status}"));
            }
        }
        let bytes = serde_json::to_vec(&checkpoint).map_err(error)?;
        self.file
            .seek(SeekFrom::Start(*self.offsets.last().unwrap()))
            .map_err(error)?;
        self.file.write_all(&bytes).map_err(error)?;
        self.offsets
            .push(self.offsets.last().unwrap() + bytes.len() as u64);
        Ok(())
    }

    fn checkpoint(&mut self, index: usize) -> Result<Checkpoint> {
        let end = *self
            .offsets
            .get(index + 1)
            .ok_or("Invalid graph page offset")?;
        let start = self.offsets[index];
        self.file.seek(SeekFrom::Start(start)).map_err(error)?;
        let mut buf = vec![0; (end - start) as usize];
        self.file.read_exact(&mut buf).map_err(error)?;
        serde_json::from_slice(&buf).map_err(error)
    }

    fn materialize(
        &mut self,
        snapshot: &Snapshot,
        index: usize,
        limit: usize,
        selected: Option<&str>,
    ) -> Result<Window> {
        let Checkpoint { mut ids, mut lanes } = self.checkpoint(index)?;
        for page in index + 1..(index + limit).min(self.offsets.len() - 1) {
            ids.extend(self.checkpoint(page)?.ids);
        }
        let length = ids.len();
        if limit > 1 {
            if index != 0 {
                ids.push(self.first.clone().unwrap());
            }
            if let Some(oid) =
                selected.filter(|oid| query::is_full_oid(oid) && !ids.iter().any(|id| id == oid))
            {
                for page in 0..self.offsets.len() - 1 {
                    if self.checkpoint(page)?.ids.iter().any(|id| id == oid) {
                        ids.push(oid.to_owned());
                        break;
                    }
                }
            }
        }
        let remotes = snapshot.fingerprint.split('\0').nth(3).unwrap();
        let mut stream = LogStream::revisions_with_remotes(
            &snapshot.path,
            &["--no-walk=unsorted"],
            &ids,
            remotes.lines().map(str::to_owned).collect(),
        )?;
        let mut rows = Vec::with_capacity(ids.len());
        for oid in ids {
            let mut row = stream
                .next()?
                .filter(|r| r.oid == oid)
                .ok_or("Graph history changed")?;
            row.unpushed = self.unpushed.as_ref().is_none_or(|set| set.contains(&oid));
            rows.push(row);
        }
        stream.finish()?;
        graph::extend_lanes(&mut rows[..length], &mut lanes);
        let selected = selected
            .and_then(|oid| rows.iter().find(|r| r.oid == oid))
            .cloned();
        let first = rows.get(if index == 0 { 0 } else { length }).cloned();
        rows.truncate(length);
        Ok(Window {
            commits: rows,
            first,
            selected,
            head_index: self.head_index,
            start: index * PAGE_SIZE,
            count: self.count,
            has_more: !self.done,
        })
    }
}

impl LogStream {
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
        )
    }

    pub(super) fn revisions(path: &Path, flags: &[&str], revisions: &[String]) -> Result<Self> {
        Self::revisions_with_remotes(path, flags, revisions, query::remotes(path).map_err(error)?)
    }

    fn revisions_with_remotes(
        path: &Path,
        flags: &[&str],
        revisions: &[String],
        remotes: Vec<String>,
    ) -> Result<Self> {
        // У репозитория могут быть тысячи веток и тегов, больше лимита аргументов ОС.
        let mut input = tempfile::tempfile().map_err(error)?;
        input
            .write_all(revisions.join("\n").as_bytes())
            .map_err(error)?;
        input.rewind().map_err(error)?;
        let mut args = vec!["log", "--stdin"];
        args.extend_from_slice(flags);
        Self::start(path, args, input.into(), remotes)
    }

    fn start<S: AsRef<std::ffi::OsStr>>(
        path: &Path,
        args: Vec<S>,
        input: Stdio,
        remotes: Vec<String>,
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
            unpushed: HashSet::new(),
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
        let row = query::parse_commit_record(
            &String::from_utf8_lossy(&self.record),
            &self.remotes,
            &self.unpushed,
        )
        .ok_or("Malformed git log")?;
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

    #[test]
    fn deep_window_preserves_selection_and_labels_after_retag() {
        let repo = tempfile::tempdir().unwrap();
        let path = repo.path();
        import(path, 1499);
        let history = GraphHistory::default();
        let id = history.open(1, Some(path)).unwrap().unwrap();
        let rows = query::log(path, 2000).unwrap();
        let window = history.window(id, 5000, 1500, Some(&rows[10].oid)).unwrap();
        assert_eq!(window.count, rows.len());
        assert_eq!(window.selected.unwrap().oid, rows[10].oid);
        assert_eq!(window.head_index, 0);
        assert!(!window.has_more);
        assert!(window.start > 0);
        assert_eq!(
            serde_json::to_value(&window.commits).unwrap(),
            serde_json::to_value(&rows[window.start..]).unwrap()
        );
        run(path, &["tag", "checkpoint", &rows[1500].oid]);
        let fresh = history.open(2, Some(path)).unwrap().unwrap();
        assert_ne!(id, fresh);
        let updated = history.page(fresh, 1500).unwrap();
        assert!(updated.commits[0]
            .refs
            .iter()
            .any(|r| r.name == "checkpoint"));
    }

    #[test]
    fn upstreams_are_unique_and_missing_refs_are_skipped() {
        let refs = "refs/heads/a 1 refs/remotes/x/a\nrefs/heads/b 2 refs/remotes/x/a\nrefs/heads/c 3 refs/remotes/x/no\nrefs/remotes/x/a 4 \nrefs/remotes/x/orphan 5 ";
        assert_eq!(
            query::upstream_refs(refs)
                .iter()
                .filter(|a| a.starts_with("refs/"))
                .collect::<Vec<_>>(),
            vec!["refs/remotes/x/a"]
        );
    }
}
