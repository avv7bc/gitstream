use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};

use super::error::GitError;
use super::mutation::run_git_mut;
use super::query::{self, run_git};

static STASH_LOCKS: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

pub(super) struct StashGuard(PathBuf);

impl Drop for StashGuard {
    fn drop(&mut self) {
        STASH_LOCKS
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .remove(&self.0);
    }
}

pub(super) fn lock_stashes(repo: &Path) -> Result<StashGuard, GitError> {
    let common = run_git(repo, &["rev-parse", "--git-common-dir"])?;
    let key = repo
        .join(common.trim())
        .canonicalize()
        .map_err(|err| error(format!("Could not find the stash directory: {err}")))?;
    if !STASH_LOCKS
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .insert(key.clone())
    {
        return Err(error("A stash or Pull operation is already in progress."));
    }
    Ok(StashGuard(key))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PullTarget {
    pub branch: String,
    pub head: String,
    pub remote: String,
    pub reference: String,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PullMode {
    Merge,
    Rebase,
    FfOnly,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullStashOptions {
    include_untracked: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PullStatus {
    Complete,
    Restored,
    Blocked,
    StashPending,
    RestoreFailed,
    RetryFailed,
    BackupKept,
}

#[derive(Debug, Serialize)]
pub struct PullOutcome {
    pub status: PullStatus,
    pub details: String,
    pub stash_oid: Option<String>,
}

fn error(message: impl Into<String>) -> GitError {
    GitError::CommandFailed {
        message: message.into(),
        hint: None,
    }
}

pub fn target(repo: &Path) -> Result<Option<PullTarget>, GitError> {
    let branch = query::current_branch_name(repo)?;
    if branch.is_empty() {
        return Ok(None);
    }
    let local_ref = format!("refs/heads/{branch}");
    let info = run_git(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream)",
            &local_ref,
        ],
    )?;
    let fields = info
        .lines()
        .map(|line| line.splitn(4, '\0').collect::<Vec<_>>())
        .find(|fields| fields.len() == 4 && fields[0] == local_ref);
    Ok(fields
        .filter(|fields| !fields[2].is_empty() && !fields[3].is_empty())
        .map(|fields| PullTarget {
            branch,
            head: fields[1].into(),
            remote: fields[2].into(),
            reference: fields[3].into(),
        }))
}

pub fn confirm_target(repo: &Path, expected: &PullTarget) -> Result<(), GitError> {
    if target(repo)?.as_ref() != Some(expected) {
        return Err(error(
            "The current branch, its HEAD, or upstream changed. Open Pull again.",
        ));
    }
    Ok(())
}

fn ensure_no_operation(repo: &Path) -> Result<(), GitError> {
    let state = query::repo_state(repo)?;
    let unmerged = !run_git(repo, &["ls-files", "--unmerged", "-z"])?.is_empty();
    if state == "clean" && !unmerged {
        return Ok(());
    }
    let operation = match state.as_str() {
        "merging" => "A merge",
        "rebasing" => "A rebase",
        "cherry-picking" => "A cherry-pick",
        "reverting" => "A revert",
        _ => "",
    };
    Err(error(match (operation, unmerged) {
        ("", _) => "Unresolved conflicts remain in the index. Resolve them first.".to_string(),
        (op, true) => format!("{op} is in progress with unresolved conflicts. Resolve them, then Continue or Abort."),
        // Без конфликтов: обычно прошлый коммит операции отклонил Git-хук
        // (pre-commit / commit-msg) — его вывод выше в Git output.
        (op, false) => format!(
            "{op} is still in progress (no conflicts). Its commit did not complete, often because a Git hook failed. Use Continue or Abort."
        ),
    }))
}

fn outcome(
    status: PullStatus,
    details: impl Into<String>,
    stash_oid: Option<String>,
) -> PullOutcome {
    PullOutcome {
        status,
        details: details.into(),
        stash_oid,
    }
}

const STASH_PREFIX: &str = "GitStream automatic Pull backup ";

fn safe_stashes(repo: &Path) -> Result<Vec<(String, String)>, GitError> {
    Ok(run_git(repo, &["stash", "list", "--format=%H%x00%gs"])?
        .lines()
        .filter_map(|line| {
            let (oid, message) = line.split_once('\0')?;
            let title = message.rsplit_once(": ")?.1;
            let token = title.strip_prefix(STASH_PREFIX)?;
            if token.len() != 32 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            Some((oid.into(), title.into()))
        })
        .collect())
}

fn save_changes(repo: &Path, options: PullStashOptions) -> Result<Option<String>, GitError> {
    let untracked = if options.include_untracked {
        "normal"
    } else {
        "no"
    };
    if run_git(
        repo,
        &[
            "status",
            "--porcelain",
            &format!("--untracked-files={untracked}"),
        ],
    )?
    .is_empty()
    {
        return Ok(None);
    }

    let mut random = [0u8; 16];
    getrandom::getrandom(&mut random)
        .map_err(|e| error(format!("Could not name Pull stash: {e}")))?;
    let token: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let message = format!("{STASH_PREFIX}{token}");
    let mut args = vec!["stash", "push", "--message", &message];
    if options.include_untracked {
        args.push("--include-untracked");
    }
    run_git_mut(repo, &args)?;

    safe_stashes(repo)?
        .into_iter()
        .find(|(_, title)| title == &message)
        .map(|(oid, _)| Some(oid))
        .ok_or_else(|| {
            error("Could not verify the automatic stash. Check Stashes before pulling again.")
        })
}

fn restore(repo: &Path, oid: &str, integration: Option<String>) -> PullOutcome {
    if let Err(failure) = run_git_mut(repo, &["stash", "apply", "--index", oid]) {
        return outcome(
            if integration.is_some() {
                PullStatus::RestoreFailed
            } else {
                PullStatus::RetryFailed
            },
            failure.to_string(),
            Some(oid.into()),
        );
    }

    // Dropping by stash index can delete another entry if external Git stashes
    // concurrently. If ours is the sole entry, compare-and-delete the actual ref.
    let dropped = run_git(repo, &["stash", "list", "--format=%H"])
        .is_ok_and(|stashes| stashes.trim() == oid)
        && run_git_mut(repo, &["update-ref", "-d", "refs/stash", oid]).is_ok();
    if dropped {
        outcome(PullStatus::Restored, integration.unwrap_or_default(), None)
    } else {
        outcome(
            PullStatus::BackupKept,
            integration.unwrap_or_default(),
            Some(oid.into()),
        )
    }
}

fn ignored_rebase_collision(
    repo: &Path,
    head: &str,
    incoming: &str,
) -> Result<Option<String>, GitError> {
    // Rebase may overwrite ignored files when checking out the new base.
    // Unlike merge, it has no --no-overwrite-ignore option.
    let ignored = run_git(
        repo,
        &[
            "ls-files",
            "--full-name",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ],
    )?;
    if ignored.is_empty() {
        return Ok(None);
    }

    let collision = |paths: &str| {
        paths
            .split_terminator('\0')
            .filter(|path| !path.is_empty())
            .find(|path| {
                let path = Path::new(path);
                ignored.split_terminator('\0').any(|local| {
                    let local = Path::new(local);
                    path.starts_with(local) || local.starts_with(path)
                })
            })
            .map(str::to_owned)
    };
    let added = run_git(
        repo,
        &[
            "diff",
            "--name-only",
            "--no-renames",
            "--no-relative",
            "--diff-filter=A",
            "-z",
            head,
            incoming,
            "--",
        ],
    )?;
    if let Some(path) = collision(&added) {
        return Ok(Some(path));
    }

    // A replayed commit can recreate an ignored path even when both tips
    // omit it, for example when a later commit deletes the path again.
    let replay_range = format!("{incoming}..{head}");
    let replayed = run_git(
        repo,
        &[
            "log",
            "--format=",
            "--name-only",
            "--no-renames",
            "--no-relative",
            "--diff-merges=separate",
            "-z",
            &replay_range,
            "--",
        ],
    )?;
    Ok(collision(&replayed))
}

pub(super) fn check_rebase_paths(
    repo: &Path,
    mode: PullMode,
    head: &str,
    incoming: &str,
) -> Result<(), GitError> {
    if mode == PullMode::Rebase {
        if let Some(path) = ignored_rebase_collision(repo, head, incoming)? {
            return Err(error(format!(
                "Rebase would overwrite an ignored file or directory: {path}"
            )));
        }
    }
    Ok(())
}

pub fn integrate(
    repo: &Path,
    expected: &PullTarget,
    mode: PullMode,
    stash: Option<PullStashOptions>,
) -> Result<PullOutcome, GitError> {
    let _guard = lock_stashes(repo)?;
    confirm_target(repo, expected)?;
    ensure_no_operation(repo)?;
    let object = format!("{}^{{commit}}", expected.reference);
    let incoming = run_git(repo, &["rev-parse", "--verify", &object])?;
    let incoming = incoming.trim();

    if run_git(
        repo,
        &["merge-base", "--is-ancestor", incoming, &expected.head],
    )
    .is_ok()
    {
        return Ok(outcome(PullStatus::Complete, String::new(), None));
    }
    if mode == PullMode::FfOnly
        && run_git(
            repo,
            &["merge-base", "--is-ancestor", &expected.head, incoming],
        )
        .is_err()
    {
        return Ok(outcome(
            PullStatus::Blocked,
            "Fast-forward is not possible.",
            None,
        ));
    }
    if let Err(failure) = check_rebase_paths(repo, mode, &expected.head, incoming) {
        return Ok(outcome(PullStatus::Blocked, failure.to_string(), None));
    }

    let saved = match stash {
        Some(options) => save_changes(repo, options)?,
        None => None,
    };
    let safety = confirm_target(repo, expected).and_then(|_| {
        // Stashing a modified .gitignore can expose newly ignored local paths.
        if saved.is_some() {
            check_rebase_paths(repo, mode, &expected.head, incoming)?;
        }
        Ok(())
    });
    if let Err(failure) = safety {
        return Ok(outcome(
            if saved.is_some() {
                PullStatus::StashPending
            } else {
                PullStatus::Blocked
            },
            failure.to_string(),
            saved,
        ));
    }
    // Merge the resolved SHA, but use the standard ref-based subject that
    // commitlint recognizes as a merge commit.
    let merge_message = match expected.reference.strip_prefix("refs/remotes/") {
        Some(branch) => format!("Merge remote-tracking branch '{branch}'"),
        None => {
            let branch = expected
                .reference
                .strip_prefix("refs/heads/")
                .unwrap_or(&expected.reference);
            format!("Merge branch '{branch}'")
        }
    };
    let args: &[&str] = match mode {
        PullMode::Merge => &[
            "merge",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-edit",
            "-m",
            &merge_message,
            incoming,
        ],
        PullMode::FfOnly => &[
            "merge",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--ff-only",
            incoming,
        ],
        PullMode::Rebase => &[
            "-c",
            "core.editor=true",
            "-c",
            "rebase.updateRefs=false",
            "rebase",
            "--no-autostash",
            incoming,
        ],
    };
    let integration = run_git_mut(repo, args);
    if integration.is_ok() && mode == PullMode::Rebase {
        super::recovery::record_rewrite(repo, "rebase", &expected.branch, &expected.head);
    }
    Ok(match (integration, saved) {
        (Ok(details), Some(oid))
            if query::current_branch_name(repo).is_ok_and(|branch| branch == expected.branch) =>
        {
            restore(repo, &oid, Some(details))
        }
        (Ok(_), Some(oid)) => outcome(
            PullStatus::StashPending,
            "The active branch changed before the stash could be restored.",
            Some(oid),
        ),
        (Ok(details), None) => outcome(PullStatus::Complete, details, None),
        (Err(failure), Some(oid)) => {
            outcome(PullStatus::StashPending, failure.to_string(), Some(oid))
        }
        (Err(failure), None) => outcome(PullStatus::Blocked, failure.to_string(), None),
    })
}

pub fn restore_pending(repo: &Path, branch: &str, oid: &str) -> Result<PullOutcome, GitError> {
    let _guard = lock_stashes(repo)?;
    if query::current_branch_name(repo)? != branch {
        return Err(error(
            "Switch to the branch that owns the automatic stash before restoring.",
        ));
    }
    ensure_no_operation(repo)?;
    if !run_git(repo, &["status", "--porcelain", "--untracked-files=no"])?.is_empty() {
        return Err(error(
            "The tracked working tree must be clean to retry restoration.",
        ));
    }
    if !safe_stashes(repo)?
        .iter()
        .any(|(stash_oid, _)| stash_oid == oid)
    {
        return Err(error("The automatic stash is no longer available."));
    }
    Ok(restore(repo, oid, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf, time::SystemTime};

    struct Repo(PathBuf);

    impl Repo {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "gitstream-pull-test-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
            ));
            fs::create_dir_all(&path).unwrap();
            let repo = Repo(path);
            repo.git(&["init", "-qb", "main"]);
            repo.git(&["config", "user.email", "test@example.com"]);
            repo.git(&["config", "user.name", "Test User"]);
            repo.git(&["config", "commit.gpgSign", "false"]);
            repo.git(&["remote", "add", "origin", "."]);
            fs::write(repo.0.join("overlap.txt"), "base\n").unwrap();
            fs::write(repo.0.join("local.txt"), "base\n").unwrap();
            repo.git(&["add", "."]);
            repo.git(&["commit", "-qm", "base"]);
            repo.git(&["checkout", "-qb", "remote-side"]);
            fs::write(repo.0.join("overlap.txt"), "upstream\n").unwrap();
            repo.git(&["commit", "-qam", "remote"]);
            repo.git(&["update-ref", "refs/remotes/origin/review", "HEAD"]);
            repo.git(&["checkout", "-q", "main"]);
            repo.git(&["branch", "--set-upstream-to=origin/review"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            run_git(&self.0, args).unwrap().trim().to_string()
        }

        fn pull(&self, mode: PullMode, include_untracked: bool) -> PullOutcome {
            let target = target(&self.0).unwrap().unwrap();
            integrate(
                &self.0,
                &target,
                mode,
                Some(PullStashOptions { include_untracked }),
            )
            .unwrap()
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn divergent_pull_uses_a_merge_subject_accepted_by_commit_hook() {
        use std::os::unix::fs::PermissionsExt;

        let repo = Repo::new();
        fs::write(repo.0.join("local.txt"), "local\n").unwrap();
        repo.git(&["commit", "-qam", "local"]);
        let head = repo.git(&["rev-parse", "HEAD"]);
        let incoming = repo.git(&["rev-parse", "origin/review"]);
        repo.git(&["config", "core.hooksPath", ".git/hooks"]);
        fs::create_dir_all(repo.0.join(".git/hooks")).unwrap();
        let hook = repo.0.join(".git/hooks/commit-msg");
        fs::write(
            &hook,
            "#!/bin/sh\nhead -n 1 \"$1\" | grep -Fx \"Merge remote-tracking branch 'origin/review'\"\n",
        )
        .unwrap();
        fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();

        let target = target(&repo.0).unwrap().unwrap();
        let outcome = integrate(&repo.0, &target, PullMode::Merge, None).unwrap();

        assert_eq!(outcome.status, PullStatus::Complete, "{outcome:?}");
        assert_eq!(
            repo.git(&["show", "-s", "--format=%P"]),
            format!("{head} {incoming}")
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("overlap.txt")).unwrap(),
            "upstream\n"
        );
        assert_eq!(query::repo_state(&repo.0).unwrap(), "clean");
    }

    #[test]
    fn resolves_configured_upstream_and_restores_index_and_untracked_files() {
        let repo = Repo::new();
        let target = target(&repo.0).unwrap().unwrap();
        assert_eq!(target.reference, "refs/remotes/origin/review");
        assert_eq!(target.remote, "origin");

        fs::write(repo.0.join("local.txt"), "staged\n").unwrap();
        repo.git(&["add", "local.txt"]);
        fs::write(repo.0.join("local.txt"), "unstaged\n").unwrap();
        fs::write(repo.0.join("untracked.txt"), "new\n").unwrap();
        let outcome = repo.pull(PullMode::Merge, true);

        assert_eq!(outcome.status, PullStatus::Restored, "{outcome:?}");
        assert_eq!(
            repo.git(&["rev-parse", "HEAD"]),
            repo.git(&["rev-parse", "origin/review"])
        );
        assert_eq!(repo.git(&["show", ":local.txt"]), "staged");
        assert_eq!(
            fs::read_to_string(repo.0.join("local.txt")).unwrap(),
            "unstaged\n"
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("untracked.txt")).unwrap(),
            "new\n"
        );
        assert!(repo.git(&["stash", "list"]).is_empty());
    }

    #[test]
    fn successful_integration_with_restore_conflict_keeps_named_backup() {
        let repo = Repo::new();
        fs::write(repo.0.join("overlap.txt"), "local\n").unwrap();
        let outcome = repo.pull(PullMode::FfOnly, false);
        assert_eq!(outcome.status, PullStatus::RestoreFailed, "{outcome:?}");
        assert_eq!(
            repo.git(&["rev-parse", "HEAD"]),
            repo.git(&["rev-parse", "origin/review"])
        );
        assert!(!repo.git(&["ls-files", "-u"]).is_empty());
        assert_eq!(
            repo.git(&["rev-parse", "refs/stash"]),
            outcome.stash_oid.unwrap()
        );
        assert_eq!(repo.git(&["show", "refs/stash:overlap.txt"]), "local");
    }

    #[test]
    fn conflicted_merge_keeps_stash_and_can_restore_after_abort() {
        let repo = Repo::new();
        fs::write(repo.0.join("overlap.txt"), "local commit\n").unwrap();
        repo.git(&["commit", "-qam", "local"]);
        fs::write(repo.0.join("local.txt"), "pending changes\n").unwrap();
        let outcome = repo.pull(PullMode::Merge, false);
        assert_eq!(outcome.status, PullStatus::StashPending, "{outcome:?}");
        let oid = outcome.stash_oid.unwrap();
        assert!(restore_pending(&repo.0, "main", &oid).is_err());
        repo.git(&["merge", "--abort"]);
        assert_eq!(
            restore_pending(&repo.0, "main", &oid).unwrap().status,
            PullStatus::Restored
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("local.txt")).unwrap(),
            "pending changes\n"
        );
    }

    #[test]
    fn divergent_ff_only_keeps_uncommitted_work_in_place() {
        let repo = Repo::new();
        repo.git(&["commit", "-qm", "local", "--allow-empty"]);
        fs::write(repo.0.join("local.txt"), "local\n").unwrap();
        let result = repo.pull(PullMode::FfOnly, false);
        assert_eq!(result.status, PullStatus::Blocked, "{result:?}");
        assert!(repo.git(&["stash", "list"]).is_empty());
        assert_eq!(repo.git(&["status", "--porcelain"]), "M local.txt");
    }

    #[test]
    fn rebase_replays_local_commits_and_restores_changes() {
        let repo = Repo::new();
        repo.git(&["commit", "-qm", "local", "--allow-empty"]);
        fs::write(repo.0.join("local.txt"), "local\n").unwrap();
        let outcome = repo.pull(PullMode::Rebase, false);
        assert_eq!(outcome.status, PullStatus::Restored, "{outcome:?}");
        assert_eq!(
            repo.git(&["rev-parse", "HEAD^"]),
            repo.git(&["rev-parse", "origin/review"])
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("local.txt")).unwrap(),
            "local\n"
        );
    }

    #[test]
    fn changed_head_or_missing_tracking_ref_never_stashes() {
        let repo = Repo::new();
        let old_target = target(&repo.0).unwrap().unwrap();
        repo.git(&["commit", "-qm", "local", "--allow-empty"]);
        fs::write(repo.0.join("local.txt"), "local\n").unwrap();
        let stash = Some(PullStashOptions {
            include_untracked: true,
        });
        assert!(integrate(&repo.0, &old_target, PullMode::Merge, stash).is_err());

        repo.git(&["update-ref", "-d", "refs/remotes/origin/review"]);
        let missing_target = target(&repo.0).unwrap().unwrap();
        assert!(integrate(&repo.0, &missing_target, PullMode::Merge, stash).is_err());
        assert!(repo.git(&["stash", "list"]).is_empty());
        assert_eq!(
            fs::read_to_string(repo.0.join("local.txt")).unwrap(),
            "local\n"
        );
    }

    #[test]
    fn restore_keeps_existing_stash_and_its_reflog_entry() {
        let repo = Repo::new();
        fs::write(repo.0.join("local.txt"), "older stash\n").unwrap();
        repo.git(&["stash", "push", "-m", "existing"]);
        let older = repo.git(&["rev-parse", "refs/stash"]);
        fs::write(repo.0.join("local.txt"), "new changes\n").unwrap();

        let outcome = repo.pull(PullMode::Merge, false);
        assert_eq!(outcome.status, PullStatus::BackupKept, "{outcome:?}");
        assert_eq!(repo.git(&["rev-parse", "stash@{1}"]), older);
        assert_eq!(
            fs::read_to_string(repo.0.join("local.txt")).unwrap(),
            "new changes\n"
        );
    }

    #[test]
    fn rebase_does_not_overwrite_ignored_local_file() {
        let repo = Repo::new();
        repo.git(&["checkout", "-q", "remote-side"]);
        fs::write(repo.0.join("ignored.txt"), "remote file\n").unwrap();
        repo.git(&["add", "ignored.txt"]);
        repo.git(&["commit", "-qm", "add upstream file"]);
        repo.git(&["update-ref", "refs/remotes/origin/review", "HEAD"]);
        repo.git(&["checkout", "-q", "main"]);
        fs::write(repo.0.join(".git/info/exclude"), "ignored.txt\n").unwrap();
        fs::write(repo.0.join("ignored.txt"), "local data\n").unwrap();

        let outcome = repo.pull(PullMode::Rebase, true);
        assert_eq!(outcome.status, PullStatus::Blocked, "{outcome:?}");
        assert_eq!(
            fs::read_to_string(repo.0.join("ignored.txt")).unwrap(),
            "local data\n"
        );
        assert!(repo.git(&["stash", "list"]).is_empty());
    }

    #[test]
    fn rebase_checks_ignore_rules_again_after_stashing() {
        let repo = Repo::new();
        fs::write(repo.0.join(".gitignore"), "private.txt\n").unwrap();
        repo.git(&["add", ".gitignore"]);
        repo.git(&["commit", "-qm", "ignore local private file"]);
        let head = repo.git(&["rev-parse", "HEAD"]);
        repo.git(&["checkout", "-qB", "remote-side"]);
        fs::write(repo.0.join("private.txt"), "upstream data\n").unwrap();
        repo.git(&["add", "-f", "private.txt"]);
        repo.git(&["commit", "-qm", "track private file upstream"]);
        repo.git(&["update-ref", "refs/remotes/origin/review", "HEAD"]);
        repo.git(&["checkout", "-q", "main"]);

        fs::write(repo.0.join(".gitignore"), "# temporarily unignored\n").unwrap();
        fs::write(repo.0.join("private.txt"), "local data\n").unwrap();
        assert!(repo.git(&["status", "--short"]).contains("?? private.txt"));

        let result = repo.pull(PullMode::Rebase, false);
        assert_eq!(result.status, PullStatus::StashPending, "{result:?}");
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), head);
        assert_eq!(
            fs::read_to_string(repo.0.join("private.txt")).unwrap(),
            "local data\n"
        );
        let stash = result.stash_oid.unwrap();
        assert_eq!(
            repo.git(&["show", &format!("{stash}:.gitignore")]),
            "# temporarily unignored"
        );
        assert_eq!(
            restore_pending(&repo.0, "main", &stash).unwrap().status,
            PullStatus::Restored
        );
        assert!(repo.git(&["status", "--short"]).contains("?? private.txt"));
    }

    #[test]
    fn rebase_does_not_overwrite_ignored_file_only_tracked_in_replayed_commits() {
        let repo = Repo::new();
        fs::write(repo.0.join(".git/info/exclude"), "private.txt\n").unwrap();
        fs::write(repo.0.join("private.txt"), "temporary committed data\n").unwrap();
        repo.git(&["add", "-f", "private.txt"]);
        repo.git(&["commit", "-qm", "temporarily track private file"]);
        repo.git(&["rm", "-q", "private.txt"]);
        repo.git(&["commit", "-qm", "remove private file again"]);
        let head = repo.git(&["rev-parse", "HEAD"]);
        fs::write(repo.0.join("private.txt"), "local data\n").unwrap();

        let result = repo.pull(PullMode::Rebase, false);
        assert_eq!(result.status, PullStatus::Blocked, "{result:?}");
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), head);
        assert_eq!(
            fs::read_to_string(repo.0.join("private.txt")).unwrap(),
            "local data\n"
        );
        assert!(repo.git(&["stash", "list"]).is_empty());
    }
}
