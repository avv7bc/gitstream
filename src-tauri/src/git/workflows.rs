use std::collections::{BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};

use super::error::{classify_git_error, GitError};
use super::mutation::run_git_mut;
use super::query::{repo_state, run_git};
use super::types::BranchWorktree;

fn fail(message: impl Into<String>) -> GitError {
    GitError::CommandFailed {
        message: message.into(),
        hint: None,
    }
}

fn io_failure(error: io::Error) -> GitError {
    fail(error.to_string())
}

struct WorktreeRecord<'a> {
    path: &'a str,
    branch: Option<&'a str>,
    head: Option<&'a str>,
}

fn worktree_records(output: &str) -> impl Iterator<Item = WorktreeRecord<'_>> {
    output.split("\0\0").filter_map(|record| {
        let mut fields = record.split('\0');
        let path = fields.next()?.strip_prefix("worktree ")?;
        let mut branch = None;
        let mut head = None;
        for field in fields {
            if let Some(name) = field.strip_prefix("branch ") {
                branch = Some(name);
            } else if let Some(oid) = field.strip_prefix("HEAD ") {
                head = Some(oid);
            }
        }
        Some(WorktreeRecord { path, branch, head })
    })
}

pub fn worktree_paths(repo: &Path) -> Result<Vec<String>, GitError> {
    if worktree_root(repo)? != fs::canonicalize(repo).map_err(io_failure)? {
        return Err(fail("Expected a Git worktree root"));
    }
    let output = run_git(repo, &["worktree", "list", "--porcelain", "-z"])?;
    Ok(worktree_records(&output)
        .map(|record| record.path.to_owned())
        .collect())
}

pub fn branch_worktrees(repo: &Path, active_dirty: Option<bool>) -> Result<HashMap<String, BranchWorktree>, GitError> {
    let output = run_git(repo, &["worktree", "list", "--porcelain", "-z"])?;
    Ok(worktree_records(&output)
        .filter_map(|record| {
            let branch = record.branch?;
            let path = Path::new(record.path);
            // A missing .git must not make Git report a parent repository's status.
            let dirty = if path == repo && active_dirty.is_some() {
                active_dirty
            } else if path.join(".git").exists() {
                run_git(
                    path,
                    &[
                        "--no-optional-locks",
                        "status",
                        "--porcelain",
                        "-z",
                        "--untracked-files=normal",
                    ],
                )
                .ok()
                .map(|status| !status.is_empty())
            } else {
                None
            };
            Some((
                branch.to_string(),
                BranchWorktree {
                    path: record.path.to_string(),
                    dirty,
                },
            ))
        })
        .collect())
}

pub fn open_worktree(
    repo: &Path,
    branch: &str,
    destination: Option<&Path>,
) -> Result<Option<PathBuf>, GitError> {
    let source = worktree_root(repo)?;
    let reference = format!("refs/heads/{branch}");
    run_git(repo, &["show-ref", "--verify", "--quiet", &reference])?;

    let worktrees = run_git(repo, &["worktree", "list", "--porcelain", "-z"])?;
    for worktree in worktree_records(&worktrees) {
        if worktree.branch == Some(reference.as_str()) {
            let path = fs::canonicalize(worktree.path).map_err(io_failure)?;
            if path == source {
                return Err(fail("This branch is already open in the current worktree"));
            }
            return Ok(Some(path));
        }
    }

    let Some(destination) = destination else {
        return Ok(None);
    };
    if !destination.is_absolute() {
        return Err(fail("Choose an absolute worktree folder"));
    }
    let destination = fs::canonicalize(destination).map_err(io_failure)?;
    if destination.starts_with(&source)
        || fs::read_dir(&destination)
            .map_err(io_failure)?
            .next()
            .is_some()
    {
        return Err(fail("Choose an empty folder outside the current worktree"));
    }
    if run_git(&destination, &["rev-parse", "--git-dir"]).is_ok() {
        return Err(fail("Choose a folder outside existing Git repositories"));
    }
    let path = destination
        .to_str()
        .ok_or_else(|| fail("The chosen folder cannot be represented as UTF-8"))?;
    run_git_mut(
        repo,
        &["worktree", "add", "--no-guess-remote", "--", path, branch],
    )?;
    Ok(Some(destination))
}

#[derive(Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct BranchWorktreeDeletion {
    path: String,
    head: String,
    files: Vec<String>,
    unmerged: bool,
}

pub fn branch_worktree_deletion(
    repo: &Path,
    branch: &str,
) -> Result<Option<BranchWorktreeDeletion>, GitError> {
    let reference = format!("refs/heads/{branch}");
    let worktrees = run_git(repo, &["worktree", "list", "--porcelain", "-z"])?;
    let mut records = worktree_records(&worktrees);
    let primary = records
        .next()
        .ok_or_else(|| fail("Missing primary worktree"))?;
    if primary.branch == Some(reference.as_str()) {
        return Err(fail(format!(
            "Cannot delete the primary worktree at {}",
            primary.path
        )));
    }
    let mut matching = records.filter(|worktree| worktree.branch == Some(reference.as_str()));
    let Some(WorktreeRecord { path, head, .. }) = matching.next() else {
        return Ok(None);
    };
    if matching.next().is_some() {
        return Err(fail(
            "The branch is checked out in more than one linked worktree",
        ));
    }

    let target = fs::canonicalize(path)
        .map_err(|error| fail(format!("Cannot open worktree at {path}: {error}")))?;
    let source = worktree_root(repo)?;
    if source.starts_with(&target) {
        return Err(fail(format!(
            "Cannot delete the worktree at {path} from this repository"
        )));
    }
    if worktree_records(&worktrees).any(|worktree| {
        fs::canonicalize(worktree.path)
            .is_ok_and(|other| other != target && other.starts_with(&target))
    }) {
        return Err(fail(format!(
            "Worktree at {path} contains another registered worktree"
        )));
    }
    let common_dir = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    if worktree_root(&target)? != target
        || run_git(&source, &common_dir)? != run_git(&target, &common_dir)?
        || run_git(&target, &["symbolic-ref", "HEAD"])?.trim_end() != reference
    {
        return Err(fail(format!(
            "Worktree at {path} no longer belongs to the branch"
        )));
    }

    let status = run_git(
        &target,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignored=matching",
            "--ignore-submodules=none",
        ],
    )?;
    let files = status
        .split('\0')
        .filter_map(|entry| entry.get(3..).map(str::to_owned))
        .collect();
    let upstream = run_git(repo, &["for-each-ref", "--format=%(upstream)", &reference])?;
    let base = run_git(repo, &["rev-parse", "--verify", "--quiet", upstream.trim()])
        .map(|oid| oid.trim_end().to_owned())
        .unwrap_or_else(|_| "HEAD".into());
    let merged = run_git(
        repo,
        &[
            "for-each-ref",
            &format!("--merged={base}"),
            "--format=%(refname)",
            &reference,
        ],
    )?;
    Ok(Some(BranchWorktreeDeletion {
        path: path.into(),
        head: head.ok_or_else(|| fail("Missing worktree HEAD"))?.into(),
        files,
        unmerged: !merged.lines().any(|name| name == reference),
    }))
}

pub fn delete_branch_with_worktree(
    repo: &Path,
    branch: &str,
    confirmed: &BranchWorktreeDeletion,
) -> Result<(), GitError> {
    // Recheck the checkout and paths so a stale confirmation cannot remove a different worktree.
    if branch_worktree_deletion(repo, branch)?.as_ref() != Some(confirmed) {
        return Err(fail(
            "The worktree changed. Review the branch deletion again.",
        ));
    }
    let mut args = vec!["worktree", "remove"];
    if !confirmed.files.is_empty() {
        args.push("--force");
    }
    args.extend(["--", &confirmed.path]);
    run_git_mut(repo, &args)?;
    super::mutation::delete_branch(repo, branch, confirmed.unmerged).map_err(|error| {
        fail(format!(
            "Worktree removed at {}. Branch deletion failed: {error}",
            confirmed.path
        ))
    })
}

fn git_with_index(repo: &Path, index: &Path, args: &[&str]) -> Result<String, GitError> {
    let output = crate::shell_env::command("git")
        .args(["-c", "core.quotePath=false", "-C"])
        .arg(repo)
        .env("GIT_INDEX_FILE", index)
        .args(args)
        .output()
        .map_err(io_failure)?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(classify_git_error(&String::from_utf8_lossy(&output.stderr)))
    }
}

struct IndexReservation {
    path: PathBuf,
    lock: Option<PathBuf>,
}

impl IndexReservation {
    fn new(repo: &Path) -> Result<Self, GitError> {
        let path = PathBuf::from(
            run_git(
                repo,
                &["rev-parse", "--path-format=absolute", "--git-path", "index"],
            )?
            .trim_end_matches(['\r', '\n']),
        );
        let mut lock = path.as_os_str().to_os_string();
        lock.push(".lock");
        let lock = PathBuf::from(lock);
        // Keep external Git commands from changing the index between the stash
        // snapshot and replacing just the selected entries.
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
            .map_err(io_failure)?;
        Ok(Self {
            path,
            lock: Some(lock),
        })
    }

    fn install(mut self, updated_index: &Path) -> Result<(), GitError> {
        let lock = self.lock.as_ref().unwrap();
        fs::copy(updated_index, lock).map_err(io_failure)?;
        fs::rename(lock, &self.path).map_err(io_failure)?;
        self.lock = None;
        Ok(())
    }
}

impl Drop for IndexReservation {
    fn drop(&mut self) {
        if let Some(lock) = &self.lock {
            let _ = fs::remove_file(lock);
        }
    }
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(parent: &Path) -> Result<Self, GitError> {
        let path = parent.join(format!("gitstream-stash-{}", rand_suffix()?));
        fs::create_dir(&path).map_err(io_failure)?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn rand_suffix() -> Result<String, GitError> {
    let mut random = [0; 8];
    getrandom::getrandom(&mut random).map_err(|error| fail(error.to_string()))?;
    Ok(format!("{:016x}", u64::from_ne_bytes(random)))
}

fn worktree_root(repo: &Path) -> Result<PathBuf, GitError> {
    let root = run_git(repo, &["rev-parse", "--show-toplevel"])?;
    fs::canonicalize(root.trim_end_matches(['\r', '\n'])).map_err(io_failure)
}

#[derive(Default)]
struct StashPaths<'a> {
    tracked: BTreeSet<&'a str>,
    untracked: BTreeSet<&'a str>,
}

fn stash_paths<'a>(status: &'a str, requested: &[String]) -> Result<StashPaths<'a>, GitError> {
    let selected: BTreeSet<&str> = requested.iter().map(String::as_str).collect();
    if selected.is_empty()
        || selected.iter().any(|name| {
            name.is_empty()
                || Path::new(name)
                    .components()
                    .any(|component| !matches!(component, Component::Normal(_)))
        })
    {
        return Err(fail("Select files inside the worktree to stash"));
    }
    let mut seen = BTreeSet::new();
    let mut paths = StashPaths::default();
    let mut entries = status.split('\0');
    while let Some(entry) = entries.next() {
        if entry.starts_with("u ") {
            return Err(fail(
                "Resolve the current conflicts before stashing changes",
            ));
        }
        if let Some(path) = entry.strip_prefix("? ") {
            if selected.contains(path) {
                paths.untracked.insert(path);
                seen.insert(path);
            }
            continue;
        }
        let (path, renamed_from) = match entry.as_bytes().first() {
            Some(b'1') => (entry.splitn(9, ' ').nth(8), None),
            Some(b'2') => {
                let mut fields = entry.splitn(10, ' ');
                let is_rename = fields.nth(8).is_some_and(|score| score.starts_with('R'));
                let old = entries.next();
                (fields.next(), old.filter(|_| is_rename))
            }
            _ => continue,
        };
        let Some(path) = path.filter(|path| selected.contains(path)) else {
            continue;
        };
        if entry.split(' ').nth(1) == Some(".A") {
            return Err(fail(
                "Stage or unstage files marked intent-to-add before stashing them",
            ));
        }
        paths.tracked.insert(path);
        if let Some(old) = renamed_from {
            paths.tracked.insert(old);
        }
        seen.insert(path);
    }
    if seen != selected {
        return Err(fail(
            "The selection changed. Refresh files and select the changes again.",
        ));
    }
    Ok(paths)
}

fn tree(repo: &Path, index: &Path) -> Result<String, GitError> {
    Ok(git_with_index(repo, index, &["write-tree"])?
        .trim()
        .to_string())
}

fn commit_tree(
    repo: &Path,
    tree: &str,
    parents: &[&str],
    message: &str,
) -> Result<String, GitError> {
    let mut args = vec!["commit-tree", "--no-gpg-sign", tree, "-m", message];
    for parent in parents {
        args.extend(["-p", *parent]);
    }
    Ok(run_git(repo, &args)?.trim().to_string())
}

fn stash_status(repo: &Path) -> Result<String, GitError> {
    run_git(
        repo,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "-uall",
        ],
    )
}

pub fn stash_selected(repo: &Path, files: &[String]) -> Result<(), GitError> {
    let _stash_lock = super::pull::lock_stashes(repo)?;
    let root = worktree_root(repo)?;
    let repo = root.as_path();
    let index = IndexReservation::new(repo)?;
    if repo_state(repo)? != "clean" {
        return Err(fail(
            "Finish the current Git operation before stashing changes",
        ));
    }
    let status = stash_status(repo)?;
    let paths = stash_paths(&status, files)?;
    for path in paths.tracked.iter().chain(&paths.untracked) {
        if fs::symlink_metadata(repo.join(path)).is_ok_and(|entry| entry.is_dir()) {
            return Err(fail(
                "Select individual files. Stashing nested worktrees and submodules is unavailable.",
            ));
        }
    }
    let head = run_git(repo, &["rev-parse", "--verify", "HEAD"])?;
    let head = head.trim();
    let scratch = Scratch::new(index.path.parent().unwrap())?;

    // A native path-limited stash still records unrelated staged changes.
    let staged = scratch.0.join("staged");
    fs::copy(&index.path, &staged).map_err(io_failure)?;
    let exclusions: Vec<_> = paths
        .tracked
        .iter()
        .map(|path| format!(":(top,exclude,literal){path}"))
        .collect();
    let mut reset = vec!["reset", "-q", "--no-refresh", head, "--", "."];
    reset.extend(exclusions.iter().map(String::as_str));
    git_with_index(repo, &staged, &reset)?;
    let staged_commit = commit_tree(repo, &tree(repo, &staged)?, &[head], "Selected file index")?;

    if !paths.tracked.is_empty() {
        let mut ls = vec!["--literal-pathspecs", "ls-files", "-z", "--"];
        ls.extend(paths.tracked.iter().copied());
        let cached = git_with_index(repo, &staged, &ls)?;
        let mut add = vec!["--literal-pathspecs", "add", "-u", "--"];
        add.extend(
            cached
                .split('\0')
                .filter(|path| paths.tracked.contains(path)),
        );
        if add.len() > 4 {
            git_with_index(repo, &staged, &add)?;
        }
    }
    let working_tree = tree(repo, &staged)?;
    let mut parents = vec![head, staged_commit.as_str()];
    let untracked = scratch.0.join("untracked");
    let untracked_commit;
    if !paths.untracked.is_empty() {
        let mut add = vec!["--literal-pathspecs", "add", "--"];
        add.extend(paths.untracked.iter().copied());
        git_with_index(repo, &untracked, &add)?;
        untracked_commit = commit_tree(
            repo,
            &tree(repo, &untracked)?,
            &[],
            "Selected untracked files",
        )?;
        parents.push(&untracked_commit);
    }
    let branch = run_git(repo, &["rev-parse", "--abbrev-ref", "HEAD"])?;
    let message = format!("On {}: Stash selected files", branch.trim());
    let stash = commit_tree(repo, &working_tree, &parents, &message)?;
    run_git_mut(repo, &["stash", "store", "-m", &message, &stash])?;

    let cleanup = (|| {
        let mut diff = vec!["--literal-pathspecs", "diff-files", "--quiet", "--"];
        diff.extend(paths.tracked.iter().copied());
        let tracked_changed =
            !paths.tracked.is_empty() && git_with_index(repo, &staged, &diff).is_err();
        let untracked_changed = !paths.untracked.is_empty()
            && git_with_index(repo, &untracked, &["diff-files", "--quiet"]).is_err();
        if tracked_changed || untracked_changed || stash_status(repo)? != status {
            return Err(fail("The worktree changed while saving the stash"));
        }
        if !paths.untracked.is_empty() {
            let mut clean = vec!["--literal-pathspecs", "clean", "-f", "--"];
            clean.extend(paths.untracked.iter().copied());
            run_git_mut(repo, &clean)?;
        }
        if !paths.tracked.is_empty() {
            let updated = scratch.0.join("updated");
            fs::copy(&index.path, &updated).map_err(io_failure)?;
            let source = format!("--source={head}");
            let mut restore = vec![
                "--literal-pathspecs",
                "restore",
                &source,
                "--staged",
                "--worktree",
                "--",
            ];
            restore.extend(paths.tracked.iter().copied());
            git_with_index(repo, &updated, &restore)?;
            index.install(&updated)?;
        }
        Ok::<(), GitError>(())
    })();
    cleanup.map_err(|error| GitError::CommandFailed {
        message: format!("Saved selected changes as stash {stash}, but could not fully clear the selected files: {error}"),
        hint: Some("Review your working tree and the saved stash before retrying".into()),
    })
}

pub fn pop_stash_with_index(repo: &Path, index: usize, expected: &str) -> Result<bool, GitError> {
    let _stash_lock = super::pull::lock_stashes(repo)?;
    let reference = format!("stash@{{{index}}}");
    if run_git(repo, &["rev-parse", "--verify", &reference])?.trim() != expected {
        return Err(fail(
            "The stash list changed. Refresh and select the stash again.",
        ));
    }
    if run_git(repo, &["diff", "--cached", "--quiet"]).is_err() {
        return Err(fail(
            "Commit, unstage, or stash the currently staged changes before restoring staging.",
        ));
    }
    run_git_mut(repo, &["stash", "apply", "--index", expected])?;
    // Git cannot compare-and-delete a single reflog entry by object ID.
    let removed = run_git(repo, &["stash", "list", "--format=%H"])
        .is_ok_and(|stashes| stashes.trim() == expected)
        && run_git_mut(repo, &["update-ref", "-d", "refs/stash", expected]).is_ok();
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::query::run_git;
    use std::fs;
    use std::path::{Path, PathBuf};

    struct Repo(PathBuf);

    impl Repo {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitstream_workflow_{}_{}_{}",
                name,
                std::process::id(),
                rand_suffix().unwrap()
            ));
            fs::create_dir(&path).unwrap();
            let repo = Self(path);
            repo.git(&["init", "-q", "-b", "main"]);
            repo.git(&["config", "user.name", "GitStream Test"]);
            repo.git(&["config", "user.email", "test@example.org"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            run_git(&self.0, args).unwrap()
        }

        fn write(&self, path: &str, data: &str) {
            fs::write(self.0.join(path), data).unwrap();
        }

        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.0.join(path)).unwrap()
        }

        fn commit(&self) {
            self.git(&["add", "--all"]);
            self.git(&["commit", "-qm", "base"]);
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn selected_stash_keeps_unrelated_index_entries_out_of_snapshot() {
        let repo = Repo::new("selected");
        repo.write("selected[1].txt", "selected base\n");
        repo.write("selected1.txt", "other base\n");
        repo.commit();
        repo.write("selected[1].txt", "selected staged\n");
        repo.write("selected1.txt", "other staged\n");
        repo.git(&["add", "--all"]);
        repo.write("selected[1].txt", "selected unstaged\n");
        repo.write("selected new.txt", "untracked selected\n");
        repo.write("unselected-new.txt", "untracked unrelated\n");

        stash_selected(
            &repo.0,
            &["selected[1].txt".into(), "selected new.txt".into()],
        )
        .unwrap();
        assert_eq!(repo.read("selected[1].txt"), "selected base\n");
        assert!(!repo.0.join("selected new.txt").exists());
        assert_eq!(repo.read("selected1.txt"), "other staged\n");
        assert_eq!(
            repo.git(&["stash", "show", "--include-untracked", "--name-only"]),
            "selected new.txt\nselected[1].txt\n"
        );
        assert_eq!(
            repo.git(&["diff", "--cached", "--name-only"]),
            "selected1.txt\n"
        );

        let stash = repo.git(&["rev-parse", "stash@{0}"]);
        assert!(pop_stash_with_index(&repo.0, 0, stash.trim()).is_err());
        assert_eq!(
            repo.git(&["diff", "--cached", "--name-only"]),
            "selected1.txt\n"
        );
        repo.git(&["reset", "-q", "HEAD", "--", "selected1.txt"]);
        assert!(pop_stash_with_index(&repo.0, 0, "wrong-id").is_err());
        assert!(pop_stash_with_index(&repo.0, 0, stash.trim()).unwrap());
        assert_eq!(repo.git(&["show", ":selected[1].txt"]), "selected staged\n");
        assert_eq!(repo.read("selected[1].txt"), "selected unstaged\n");
        assert_eq!(repo.read("selected new.txt"), "untracked selected\n");
    }

    #[test]
    fn selected_stash_recreates_both_sides_of_staged_rename() {
        let repo = Repo::new("rename");
        repo.write("before.txt", "original\n");
        repo.commit();
        repo.git(&["mv", "before.txt", "after.txt"]);
        let status = super::super::query::status(&repo.0).unwrap();
        assert_eq!(status[0].path, "after.txt");
        assert_eq!(status[0].state, "renamed");
        stash_selected(&repo.0, &["after.txt".into()]).unwrap();
        assert_eq!(repo.read("before.txt"), "original\n");
        assert!(!repo.0.join("after.txt").exists());
        assert!(repo.git(&["status", "--short"]).is_empty());
        repo.git(&["stash", "pop", "--index"]);
        assert_eq!(
            repo.git(&["status", "--short"]),
            "R  before.txt -> after.txt\n"
        );
    }

    #[test]
    fn selected_stash_rejects_stale_paths_and_respects_the_git_index_lock() {
        let repo = Repo::new("index_lock");
        repo.write("file", "base\n");
        repo.commit();
        repo.write("file", "local changes\n");

        assert!(stash_selected(&repo.0, &["missing".into()]).is_err());
        let lock = repo.0.join(".git/index.lock");
        assert!(!lock.exists());
        fs::write(&lock, "another git operation").unwrap();
        assert!(stash_selected(&repo.0, &["file".into()]).is_err());
        assert_eq!(fs::read_to_string(lock).unwrap(), "another git operation");
        assert_eq!(repo.read("file"), "local changes\n");
        assert!(repo.git(&["stash", "list"]).is_empty());
    }

    #[test]
    fn selected_stash_preserves_intent_to_add_on_refusal() {
        let repo = Repo::new("intent_to_add");
        repo.write("file", "base\n");
        repo.commit();
        repo.write("new file", "uncommitted\n");
        repo.git(&["add", "-N", "new file"]);

        assert!(stash_selected(&repo.0, &["new file".into()]).is_err());
        assert_eq!(repo.git(&["status", "--short"]), " A \"new file\"\n");
        assert!(repo.git(&["stash", "list"]).is_empty());
    }

    #[test]
    fn pop_with_index_keeps_other_stashes_and_reports_when_backup_remains() {
        let repo = Repo::new("pop_with_backup");
        repo.write("first", "base\n");
        repo.write("selected", "base\n");
        repo.commit();
        repo.write("first", "older stash\n");
        repo.git(&["stash", "push", "-qm", "older"]);
        repo.write("selected", "selected stage\n");
        repo.git(&["add", "selected"]);
        stash_selected(&repo.0, &["selected".into()]).unwrap();
        let entries = repo.git(&["stash", "list", "--format=%H"]);
        let selected = entries.lines().next().unwrap();

        assert!(!pop_stash_with_index(&repo.0, 0, selected).unwrap());
        assert_eq!(repo.git(&["stash", "list", "--format=%H"]), entries);
        assert_eq!(repo.git(&["show", ":selected"]), "selected stage\n");
        assert_eq!(repo.read("first"), "base\n");
    }

    #[test]
    fn commit_overlap_reads_root_empty_and_first_parent_merge_paths() {
        use crate::git::overlap::commit_paths;
        let repo = Repo::new("commit_overlap");
        repo.write("common", "base\n");
        repo.commit();
        let root = repo.git(&["rev-parse", "HEAD"]).trim().to_string();

        repo.git(&["checkout", "-b", "side"]);
        repo.write("common", "from side\n");
        repo.git(&["add", "--all"]);
        repo.git(&["commit", "-qm", "side"]);
        let side = repo.git(&["rev-parse", "HEAD"]).trim().to_string();

        repo.git(&["checkout", "main"]);
        repo.git(&["commit", "--allow-empty", "-qm", "empty"]);
        let empty = repo.git(&["rev-parse", "HEAD"]).trim().to_string();
        repo.git(&["merge", "--no-ff", "-m", "merge", "side"]);
        let merge = repo.git(&["rev-parse", "HEAD"]).trim().to_string();

        let paths = commit_paths(&repo.0, &[root.clone(), empty.clone(), merge.clone(), side.clone()]).unwrap();
        assert_eq!(paths[&root], ["common"]);
        assert!(paths[&empty].is_empty());
        assert_eq!(paths[&merge], ["common"]);
        assert_eq!(paths[&side], ["common"]);
        assert!(commit_paths(&repo.0, &["--all".into()]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn commit_overlap_preserves_newlines_in_paths() {
        let repo = Repo::new("overlap_newline");
        repo.write("\nfirst", "text\n");
        repo.write("second\nline", "text\n");
        repo.commit();
        let oid = repo.git(&["rev-parse", "HEAD"]).trim().to_string();
        let paths = crate::git::overlap::commit_paths(&repo.0, std::slice::from_ref(&oid)).unwrap();
        assert_eq!(paths[&oid], ["\nfirst", "second\nline"]);
    }

    #[test]
    fn stash_preview_reads_saved_index_and_untracked_without_mutation() {
        use crate::git::stash_preview::{files, file_diff, Mode};
        let repo = Repo::new("stash_preview");
        repo.write("literal[1]", "base\n");
        repo.commit();
        let base = repo.git(&["rev-parse", "HEAD"]);
        repo.write("literal[1]", "staged\n");
        repo.git(&["add", "--", "literal[1]"]);
        repo.write("literal[1]", "working\n");
        repo.write("новый файл", "untracked\n");
        repo.git(&["stash", "push", "-u", "-m", "original"]);
        let oid = repo.git(&["rev-parse", "stash@{0}"]);

        repo.write("literal[1]", "later stash\n");
        repo.git(&["stash", "push", "-m", "later"]);
        let stashes = repo.git(&["stash", "list"]);
        let index = fs::read(repo.0.join(".git/index")).unwrap();
        let saved = files(&repo.0, oid.trim(), Mode::Saved, None).unwrap();
        assert_eq!(saved.len(), 2);
        let tracked = saved.iter().find(|f| f.path == "literal[1]").unwrap();
        let untracked = saved.iter().find(|f| f.untracked).unwrap();

        for (mode, compare, file, expected) in [
            (Mode::Saved, None, tracked, "working"),
            (Mode::Selected, Some(base.trim()), tracked, "working"),
            (Mode::Head, None, tracked, "working"),
            (Mode::Staged, None, tracked, "staged"),
            (Mode::Unstaged, None, tracked, "working"),
            (Mode::Saved, None, untracked, "untracked"),
        ] {
            let diff = file_diff(&repo.0, oid.trim(), mode, compare, file).unwrap();
            assert!(diff.hunks[0].lines.iter().any(|line| line.content == expected));
        }
        assert_eq!(repo.git(&["stash", "list"]), stashes);
        assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), index);
        assert_eq!(repo.read("literal[1]"), "base\n");
        assert!(!repo.0.join("новый файл").exists());
    }

    #[test]
    fn branch_worktree_status_tracks_external_changes() {
        let repo = Repo::new("worktree_status");
        repo.write("file", "base\n");
        repo.commit();
        let destination = Scratch::new(&std::env::temp_dir()).unwrap();
        let path = destination.0.join("external worktree");
        repo.git(&["worktree", "add", "-b", "review", path.to_str().unwrap()]);

        let current_dirty = |cached| branch_worktrees(&repo.0, cached).unwrap().into_values()
            .find(|tree| Path::new(&tree.path) == repo.0).unwrap().dirty;
        fs::create_dir(repo.0.join("nested")).unwrap();
        repo.write("nested/new", "untracked");
        let dirty = !super::super::query::status(&repo.0).unwrap().is_empty();
        assert!(dirty);
        assert_eq!(current_dirty(Some(dirty)), current_dirty(None));
        let review = || branch_worktrees(&repo.0, None).unwrap().remove("refs/heads/review").unwrap();
        assert_eq!(Path::new(&review().path), path.canonicalize().unwrap());
        assert_eq!(review().dirty, Some(false));
        fs::write(path.join("untracked"), "new").unwrap();
        assert_eq!(review().dirty, Some(true));
        fs::remove_dir_all(&path).unwrap();
        assert_eq!(review().dirty, None);
    }

    #[test]
    fn existing_or_new_linked_worktree_leaves_original_changes_in_place() {
        let repo = Repo::new("worktree_source");
        let destination = Scratch::new(&std::env::temp_dir()).unwrap();
        let path = destination.0.join("linked tree");
        fs::create_dir(&path).unwrap();
        repo.write("file", "base\n");
        repo.commit();
        repo.git(&["branch", "feature/example"]);
        repo.write("file", "original uncommitted changes\n");

        assert_eq!(
            open_worktree(&repo.0, "feature/example", None).unwrap(),
            None
        );
        let opened = open_worktree(&repo.0, "feature/example", Some(&path)).unwrap();
        let path = fs::canonicalize(path).unwrap();
        assert_eq!(opened.as_deref(), Some(path.as_path()));
        assert_eq!(
            run_git(&path, &["branch", "--show-current"]).unwrap(),
            "feature/example\n"
        );
        assert_eq!(
            open_worktree(&repo.0, "feature/example", None)
                .unwrap()
                .as_deref(),
            Some(path.as_path())
        );
        assert_eq!(repo.read("file"), "original uncommitted changes\n");
        assert_eq!(fs::read_to_string(path.join("file")).unwrap(), "base\n");
        assert!(open_worktree(&repo.0, "main", None).is_err());
        assert!(open_worktree(&repo.0, "missing", Some(Path::new("/"))).is_err());
    }

    #[test]
    fn deletes_confirmed_dirty_worktree_and_merged_branch() {
        let repo = Repo::new("delete_dirty_worktree");
        repo.write("file", "base\n");
        repo.write(".gitignore", "ignored/\n");
        repo.commit();
        let path = repo.0.join("linked tree");
        repo.git(&["worktree", "add", "-b", "topic", path.to_str().unwrap()]);
        fs::write(path.join("file"), "local change\n").unwrap();
        fs::write(path.join("new file"), "untracked\n").unwrap();
        fs::create_dir(path.join("ignored")).unwrap();
        fs::write(path.join("ignored/cache"), "ignored\n").unwrap();

        assert!(super::super::mutation::delete_branch(&repo.0, "topic", false).is_err());
        let confirmed = branch_worktree_deletion(&repo.0, "topic").unwrap().unwrap();
        assert_eq!(confirmed.files, ["file", "new file", "ignored/"]);
        assert!(!confirmed.unmerged);
        assert!(path.exists());
        delete_branch_with_worktree(&repo.0, "topic", &confirmed).unwrap();
        assert!(!path.exists());
        assert!(repo.git(&["branch", "--list", "topic"]).is_empty());
        assert_eq!(repo.read("file"), "base\n");
        assert_eq!(
            repo.git(&[
                "for-each-ref",
                "--count=1",
                "--format=%(objectname)",
                "refs/gitstream/deleted-branches"
            ])
            .trim(),
            confirmed.head
        );
    }

    #[test]
    fn leaves_branch_and_worktree_on_changed_preview_or_remove_failure() {
        let repo = Repo::new("refuse_worktree_delete");
        repo.write("file", "base\n");
        repo.commit();
        let path = repo.0.join("linked tree");
        let path_arg = path.to_str().unwrap();
        repo.git(&["worktree", "add", "-b", "topic", path_arg]);

        let clean = branch_worktree_deletion(&repo.0, "topic").unwrap().unwrap();
        assert!(clean.files.is_empty());
        fs::write(path.join("file"), "local change\n").unwrap();
        assert!(delete_branch_with_worktree(&repo.0, "topic", &clean).is_err());
        assert!(branch_worktree_deletion(&repo.0, "main").is_err());
        assert!(branch_worktree_deletion(&path, "topic").is_err());

        let dirty = branch_worktree_deletion(&repo.0, "topic").unwrap().unwrap();
        repo.git(&["worktree", "lock", path_arg]);
        let error = delete_branch_with_worktree(&repo.0, "topic", &dirty).unwrap_err();
        assert!(error.to_string().contains("locked"), "{error}");
        assert_eq!(
            fs::read_to_string(path.join("file")).unwrap(),
            "local change\n"
        );
        assert!(!repo.git(&["branch", "--list", "topic"]).is_empty());
        repo.git(&["worktree", "unlock", path_arg]);
    }

    #[test]
    fn warns_about_unmerged_worktree_branch_before_deleting() {
        let repo = Repo::new("delete_unmerged_worktree");
        repo.write("file", "base\n");
        repo.commit();
        let path = repo.0.join("linked tree");
        repo.git(&["worktree", "add", "-b", "topic", path.to_str().unwrap()]);
        run_git(&path, &["commit", "--allow-empty", "-qm", "topic only"]).unwrap();

        let confirmed = branch_worktree_deletion(&repo.0, "topic").unwrap().unwrap();
        assert!(confirmed.unmerged);
        assert!(confirmed.files.is_empty());
        delete_branch_with_worktree(&repo.0, "topic", &confirmed).unwrap();
        assert!(!path.exists());
        assert!(repo.git(&["branch", "--list", "topic"]).is_empty());
    }
}
