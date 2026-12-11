use std::{path::Path, time::SystemTime};

use serde::{Deserialize, Serialize};

use super::{
    error::GitError,
    mutation::run_git_mut,
    query::{current_branch_name, repo_state, run_git},
};

const DELETIONS: &str = "refs/gitstream/deleted-branches/";
const RESTORED: &str = "refs/gitstream/previous-rewrites/";
const REWRITES: &str = "refs/gitstream/rewrites/";

#[derive(Serialize)]
pub struct RecoveryEntry {
    id: String,
    kind: &'static str,
    branch: String,
    previous: String,
    current: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct DeletedBranch {
    name: String,
    remote: Option<String>,
    merge: Option<String>,
}

fn error(message: &str) -> GitError {
    GitError::CommandFailed {
        message: message.to_owned(),
        hint: None,
    }
}

pub(super) fn object_id(repo: &Path, reference: &str) -> Result<String, GitError> {
    Ok(
        run_git(repo, &["rev-parse", "--verify", "--quiet", reference])?
            .trim()
            .to_owned(),
    )
}

fn config_value(repo: &Path, branch: &str, key: &str) -> Option<String> {
    let output = run_git(
        repo,
        &[
            "config",
            "--local",
            "--null",
            "--get",
            &format!("branch.{branch}.{key}"),
        ],
    )
    .ok()?;
    Some(output.strip_suffix('\0')?.to_owned())
}

fn backup_ref(prefix: &str) -> Result<String, GitError> {
    let time = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut random = [0; 8];
    getrandom::getrandom(&mut random)
        .map_err(|_| error("Could not allocate a recovery reference"))?;
    Ok(format!(
        "{prefix}{time:013}-{:016x}",
        u64::from_ne_bytes(random)
    ))
}

pub fn back_up_branch(repo: &Path, branch: &str) -> Result<String, GitError> {
    let branch_ref = format!("refs/heads/{branch}");
    run_git(repo, &["check-ref-format", &branch_ref])?;
    let previous = object_id(repo, &branch_ref)?;
    let backup = backup_ref(DELETIONS)?;
    let metadata = serde_json::to_string(&DeletedBranch {
        name: branch.to_owned(),
        remote: config_value(repo, branch, "remote"),
        merge: config_value(repo, branch, "merge"),
    })
    .map_err(|_| error("Could not write branch recovery metadata"))?;
    run_git_mut(
        repo,
        &[
            "update-ref",
            "--create-reflog",
            "-m",
            &metadata,
            &backup,
            &previous,
            "",
        ],
    )?;
    Ok(backup)
}

fn deletion_metadata(repo: &Path, reference: &str) -> Result<DeletedBranch, GitError> {
    let output = run_git(
        repo,
        &["reflog", "show", "-1", "--format=%gs", reference, "--"],
    )?;
    serde_json::from_str(&output).map_err(|_| error("Branch recovery metadata is unavailable"))
}

#[derive(Serialize, Deserialize)]
struct Rewrite {
    branch: String,
    current: String,
    kind: String,
}

pub(super) fn rewrite_start(repo: &Path) -> Option<(String, String)> {
    let branch = current_branch_name(repo).ok()?;
    if branch.is_empty() {
        return None;
    }
    Some((branch, object_id(repo, "HEAD").ok()?))
}

pub(super) fn run_rewrite(repo: &Path, kind: &str, args: &[&str]) -> Result<String, GitError> {
    let before = rewrite_start(repo);
    let result = run_git_mut(repo, args)?;
    if let Some((branch, head)) = before {
        record_rewrite(repo, kind, &branch, &head);
    }
    Ok(result)
}

pub(super) fn continuing_rebase(repo: &Path) -> Option<(String, String)> {
    for directory in ["rebase-merge", "rebase-apply"] {
        let path = run_git(repo, &["rev-parse", "--git-path", directory]).ok()?;
        let path = repo.join(path.trim_end_matches(['\r', '\n']));
        if !path.is_dir() {
            continue;
        }
        if path.join("update-refs").exists() {
            return None;
        }
        let name = std::fs::read_to_string(path.join("head-name")).ok()?;
        let branch = name.trim().strip_prefix("refs/heads/")?.to_owned();
        let previous = std::fs::read_to_string(path.join("orig-head")).ok()?;
        return Some((branch, previous.trim().to_owned()));
    }
    None
}

pub(super) fn record_rewrite(repo: &Path, kind: &str, branch: &str, previous: &str) {
    let Some((checked_out, current)) = rewrite_start(repo) else {
        return;
    };
    if checked_out != branch || current == previous {
        return;
    }
    let Ok(reference) = backup_ref(REWRITES) else {
        return;
    };
    let record = Rewrite {
        branch: checked_out,
        current,
        kind: kind.to_owned(),
    };
    if let Ok(metadata) = serde_json::to_string(&record) {
        let _ = run_git_mut(
            repo,
            &[
                "update-ref",
                "--create-reflog",
                "-m",
                &metadata,
                &reference,
                previous,
                "",
            ],
        );
    }
}

fn current_rewrite(repo: &Path) -> Option<RecoveryEntry> {
    if repo_state(repo).ok()? != "clean" {
        return None;
    }
    let (branch, current) = rewrite_start(repo)?;
    for (reference, previous) in recovery_refs(repo, REWRITES).ok()? {
        let Ok(output) = run_git(
            repo,
            &["reflog", "show", "-1", "--format=%gs", &reference, "--"],
        ) else {
            continue;
        };
        let Ok(record) = serde_json::from_str::<Rewrite>(&output) else {
            continue;
        };
        if record.current == current && record.branch == branch {
            let kind = match record.kind.as_str() {
                "amend" => "amend",
                "rebase" => "rebase",
                _ => continue,
            };
            return Some(RecoveryEntry {
                id: reference,
                kind,
                branch,
                previous,
                current: Some(current),
            });
        }
    }
    None
}

fn recovery_refs(repo: &Path, prefix: &str) -> Result<Vec<(String, String)>, GitError> {
    Ok(run_git(
        repo,
        &[
            "for-each-ref",
            "--sort=-refname",
            "--format=%(refname)%00%(objectname)",
            prefix,
        ],
    )?
    .lines()
    .filter_map(|line| {
        line.split_once('\0')
            .map(|(r, oid)| (r.to_owned(), oid.to_owned()))
    })
    .collect())
}

pub fn list(repo: &Path) -> Result<Vec<RecoveryEntry>, GitError> {
    let mut entries: Vec<_> = current_rewrite(repo).into_iter().collect();
    for (reference, oid) in recovery_refs(repo, DELETIONS)? {
        let Ok(metadata) = deletion_metadata(repo, &reference) else {
            continue;
        };
        let branch_ref = format!("refs/heads/{}", metadata.name);
        if (object_id(repo, &branch_ref).is_ok()
            && !restoration_started(repo, &branch_ref, &reference, &oid))
            || entries
                .iter()
                .any(|entry| entry.kind == "delete_branch" && entry.branch == metadata.name)
        {
            continue;
        }
        entries.push(RecoveryEntry {
            id: reference,
            kind: "delete_branch",
            branch: metadata.name,
            previous: oid,
            current: None,
        });
        if entries.len() == 25 {
            break;
        }
    }
    Ok(entries)
}

fn restore_message(id: &str) -> String {
    format!("gitstream: restore deleted branch {id}")
}

fn restoration_started(repo: &Path, branch: &str, id: &str, expected: &str) -> bool {
    object_id(repo, branch).is_ok_and(|oid| oid == expected)
        && run_git(
            repo,
            &["reflog", "show", "-1", "--format=%gs", branch, "--"],
        )
        .is_ok_and(|message| message.trim_end() == restore_message(id))
}

fn restore_branch(repo: &Path, entry: &RecoveryEntry) -> Result<(), GitError> {
    let metadata = deletion_metadata(repo, &entry.id)?;
    let branch_ref = format!("refs/heads/{}", metadata.name);
    run_git(repo, &["check-ref-format", &branch_ref])?;
    if !restoration_started(repo, &branch_ref, &entry.id, &entry.previous) {
        run_git_mut(
            repo,
            &[
                "update-ref",
                "--create-reflog",
                "-m",
                &restore_message(&entry.id),
                &branch_ref,
                &entry.previous,
                "",
            ],
        )?;
    }
    if let (Some(remote), Some(merge)) = (metadata.remote, metadata.merge) {
        run_git_mut(
            repo,
            &[
                "config",
                "--local",
                "--replace-all",
                &format!("branch.{}.remote", metadata.name),
                &remote,
            ],
        )?;
        run_git_mut(
            repo,
            &[
                "config",
                "--local",
                "--replace-all",
                &format!("branch.{}.merge", metadata.name),
                &merge,
            ],
        )?;
    }
    run_git_mut(repo, &["update-ref", "-d", &entry.id, &entry.previous])?;
    Ok(())
}

pub fn undo(repo: &Path, id: &str, previous: &str, current: Option<&str>) -> Result<(), GitError> {
    let entry = list(repo)?
        .into_iter()
        .find(|entry| {
            entry.id == id && entry.previous == previous && entry.current.as_deref() == current
        })
        .ok_or_else(|| error("The selected operation is no longer available for recovery"))?;
    let Some(current) = entry.current.as_deref() else {
        return restore_branch(repo, &entry);
    };

    let tracked = run_git(
        repo,
        &[
            "status",
            "--porcelain=v1",
            "--untracked-files=no",
            "--ignore-submodules=none",
        ],
    )?;
    let index_is_clean = tracked.lines().all(|line| line.starts_with(' '));
    if !index_is_clean || (entry.kind == "rebase" && !tracked.is_empty()) {
        return Err(error("Commit or stash staged changes before undoing an amend, or all tracked changes before undoing a rebase"));
    }
    let branch_ref = format!("refs/heads/{}", entry.branch);
    if current_branch_name(repo)? != entry.branch || object_id(repo, "HEAD")? != current {
        return Err(error("The checked-out branch changed while preparing Undo"));
    }

    // Keep the rewritten tip reachable even after the worktree moves back.
    let backup = backup_ref(RESTORED)?;
    run_git_mut(repo, &["update-ref", &backup, current, ""])?;
    let restored = if entry.kind == "amend" {
        run_git_mut(
            repo,
            &[
                "update-ref",
                "-m",
                "gitstream: undo amend",
                &branch_ref,
                &entry.previous,
                current,
            ],
        )
    } else {
        run_git_mut(
            repo,
            &[
                "checkout",
                "--no-overwrite-ignore",
                "-B",
                &entry.branch,
                &entry.previous,
                "--",
            ],
        )
    };
    if let Err(failure) = restored {
        let _ = run_git_mut(repo, &["update-ref", "-d", &backup, current]);
        return Err(failure);
    }
    run_git_mut(repo, &["update-ref", "-d", &entry.id, &entry.previous])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf, time::SystemTime};

    struct Repo(PathBuf);

    impl Repo {
        fn new() -> Self {
            let time = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap();
            let repo = Self(std::env::temp_dir().join(format!(
                "gitstream-recovery-{}-{}",
                std::process::id(),
                time.as_nanos()
            )));
            fs::create_dir_all(&repo.0).unwrap();
            repo.git(&["init", "-q", "-b", "main"]);
            repo.git(&["config", "user.name", "Recovery Test"]);
            repo.git(&["config", "user.email", "recovery@example.org"]);
            repo.git(&["config", "core.logAllRefUpdates", "true"]);
            fs::write(repo.0.join("base"), "base").unwrap();
            repo.git(&["add", "base"]);
            repo.git(&["commit", "-qm", "base"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            crate::git::query::run_git(&self.0, args)
                .unwrap()
                .trim()
                .to_owned()
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn deleted_branch_is_restored_with_tracking() {
        let repo = Repo::new();
        repo.git(&["branch", "--track", "topic", "main"]);
        let oid = repo.git(&["rev-parse", "topic"]);
        crate::git::mutation::delete_branch(&repo.0, "topic", false).unwrap();
        let candidates = list(&repo.0).unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].branch, "topic");
        undo(
            &repo.0,
            &candidates[0].id,
            &candidates[0].previous,
            candidates[0].current.as_deref(),
        )
        .unwrap();
        assert_eq!(repo.git(&["rev-parse", "topic"]), oid);
        assert_eq!(
            repo.git(&["rev-parse", "--abbrev-ref", "topic@{upstream}"]),
            "main"
        );
        assert!(list(&repo.0).unwrap().is_empty());
    }

    #[test]
    fn refused_branch_deletion_does_not_leave_a_recovery_entry() {
        let repo = Repo::new();
        assert!(crate::git::mutation::delete_branch(&repo.0, "main", true).is_err());
        assert!(repo.git(&["for-each-ref", DELETIONS]).is_empty());
        assert_eq!(repo.git(&["branch", "--show-current"]), "main");
    }

    #[test]
    fn branch_restoration_can_retry_if_config_is_locked() {
        let repo = Repo::new();
        repo.git(&["branch", "--track", "topic", "main"]);
        crate::git::mutation::delete_branch(&repo.0, "topic", false).unwrap();
        let entry = list(&repo.0).unwrap().remove(0);
        let lock = repo.0.join(".git/config.lock");
        fs::write(&lock, "").unwrap();
        assert!(undo(&repo.0, &entry.id, &entry.previous, None).is_err());
        assert_eq!(list(&repo.0).unwrap()[0].id, entry.id);
        fs::remove_file(lock).unwrap();
        undo(&repo.0, &entry.id, &entry.previous, None).unwrap();
        assert_eq!(
            repo.git(&["rev-parse", "--abbrev-ref", "topic@{upstream}"]),
            "main"
        );
        assert!(list(&repo.0).unwrap().is_empty());
    }

    #[test]
    fn undo_amend_restores_index_and_preserves_unstaged_edits() {
        let repo = Repo::new();
        let oid = repo.git(&["rev-parse", "HEAD"]);
        fs::write(repo.0.join("base"), "amended").unwrap();
        repo.git(&["add", "base"]);
        crate::git::mutation::commit(&repo.0, "amended", true).unwrap();
        fs::write(repo.0.join("base"), "work in progress").unwrap();
        let candidates = list(&repo.0).unwrap();
        assert_eq!(candidates[0].kind, "amend");
        undo(
            &repo.0,
            &candidates[0].id,
            &candidates[0].previous,
            candidates[0].current.as_deref(),
        )
        .unwrap();
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), oid);
        assert_eq!(repo.git(&["show", ":base"]), "amended");
        assert_eq!(
            fs::read_to_string(repo.0.join("base")).unwrap(),
            "work in progress"
        );
    }

    #[test]
    fn undo_rebase_requires_current_tip_and_clean_tracked_files() {
        let repo = Repo::new();
        repo.git(&["switch", "-qc", "topic"]);
        repo.git(&["commit", "--allow-empty", "-qm", "topic work"]);
        repo.git(&["branch", "stacked"]);
        let stacked = repo.git(&["rev-parse", "stacked"]);
        repo.git(&["commit", "--allow-empty", "-qm", "more topic work"]);
        let before = repo.git(&["rev-parse", "HEAD"]);
        repo.git(&["switch", "-q", "main"]);
        fs::write(repo.0.join("remote"), "from main").unwrap();
        repo.git(&["add", "remote"]);
        repo.git(&["commit", "-qm", "main update"]);
        repo.git(&["switch", "-q", "topic"]);
        repo.git(&["config", "rebase.updateRefs", "true"]);
        crate::git::mutation::rebase(&repo.0, "main").unwrap();
        assert_eq!(repo.git(&["rev-parse", "stacked"]), stacked);
        let candidates = list(&repo.0).unwrap();
        let record = &candidates[0];
        assert_eq!(record.kind, "rebase");
        fs::write(repo.0.join("base"), "unsaved").unwrap();
        assert!(undo(
            &repo.0,
            &record.id,
            &record.previous,
            record.current.as_deref()
        )
        .is_err());
        assert_eq!(repo.git(&["show", "HEAD:remote"]), "from main");
        repo.git(&["restore", "base"]);
        undo(
            &repo.0,
            &record.id,
            &record.previous,
            record.current.as_deref(),
        )
        .unwrap();
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
        assert!(!repo.0.join("remote").exists());
    }

    #[test]
    fn undo_rebase_preserves_ignored_file_in_the_way() {
        let repo = Repo::new();
        fs::write(repo.0.join(".gitignore"), "private\n").unwrap();
        fs::write(repo.0.join("private"), "old tracked file").unwrap();
        repo.git(&["add", ".gitignore"]);
        repo.git(&["add", "-f", "private"]);
        repo.git(&["commit", "-qm", "before"]);
        let previous = repo.git(&["rev-parse", "HEAD"]);
        repo.git(&["rm", "private"]);
        repo.git(&["commit", "-qm", "after"]);
        let current = repo.git(&["rev-parse", "HEAD"]);
        record_rewrite(&repo.0, "rebase", "main", &previous);
        fs::write(repo.0.join("private"), "ignored local data").unwrap();
        let candidates = list(&repo.0).unwrap();
        let record = &candidates[0];
        assert!(undo(
            &repo.0,
            &record.id,
            &record.previous,
            record.current.as_deref()
        )
        .is_err());
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), current);
        assert_eq!(
            fs::read_to_string(repo.0.join("private")).unwrap(),
            "ignored local data"
        );
    }
}
