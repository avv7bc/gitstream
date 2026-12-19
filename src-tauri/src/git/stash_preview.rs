use std::path::Path;

use serde::{Deserialize, Serialize};

use super::error::GitError;
use super::query::{parse_diff_single, run_git};
use super::types::FileDiff;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Saved,
    Staged,
    Unstaged,
    Head,
    Selected,
}

#[derive(Deserialize, Serialize)]
pub struct StashFile {
    pub path: String,
    pub untracked: bool,
}

fn error(message: &str) -> GitError {
    GitError::CommandFailed {
        message: message.to_string(),
        hint: None,
    }
}

pub(super) fn is_full_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && oid.bytes().all(|byte| byte.is_ascii_hexdigit())
}

struct Snapshot {
    from: String,
    to: String,
    untracked: Option<String>,
}

fn snapshot(
    repo: &Path,
    oid: &str,
    mode: Mode,
    compare: Option<&str>,
) -> Result<Snapshot, GitError> {
    if !is_full_oid(oid) {
        return Err(error("Invalid stash object ID"));
    }
    let parents = run_git(repo, &["rev-list", "--parents", "--max-count=1", oid, "--"])?;
    let fields: Vec<&str> = parents.split_whitespace().collect();
    let [_, base, index, rest @ ..] = fields.as_slice() else {
        return Err(error("The saved stash has no index snapshot"));
    };

    let (from, to) = match mode {
        Mode::Saved => (*base, oid),
        Mode::Staged => (*base, *index),
        Mode::Unstaged => (*index, oid),
        Mode::Head => ("HEAD", oid),
        Mode::Selected => (
            compare
                .filter(|value| is_full_oid(value))
                .ok_or_else(|| error("Invalid comparison commit"))?,
            oid,
        ),
    };
    Ok(Snapshot {
        from: from.to_string(),
        to: to.to_string(),
        untracked: if matches!(mode, Mode::Staged) {
            None
        } else {
            rest.first().map(|oid| oid.to_string())
        },
    })
}

impl Snapshot {
    fn args(&self, untracked: bool) -> Result<Vec<&str>, GitError> {
        let mut args = vec!["--literal-pathspecs"];
        if untracked {
            args.extend(["diff-tree", "--root", "-r", "--no-commit-id"]);
        } else {
            args.push("diff");
        }
        args.extend([
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
        ]);
        if untracked {
            args.push(
                self.untracked
                    .as_deref()
                    .ok_or_else(|| error("The stash has no untracked snapshot"))?,
            );
        } else {
            args.extend([self.from.as_str(), self.to.as_str()]);
        }
        Ok(args)
    }
}

pub fn files(
    repo: &Path,
    oid: &str,
    mode: Mode,
    compare: Option<&str>,
) -> Result<Vec<StashFile>, GitError> {
    let snapshot = snapshot(repo, oid, mode, compare)?;
    let mut files = Vec::new();
    for untracked in [false, true] {
        if untracked && snapshot.untracked.is_none() {
            continue;
        }
        let mut args = snapshot.args(untracked)?;
        args.extend(["--name-only", "-z", "--"]);
        let paths = run_git(repo, &args)?;
        files.extend(paths.split_terminator('\0').map(|path| StashFile {
            path: path.to_string(),
            untracked,
        }));
    }
    Ok(files)
}

pub fn file_diff(
    repo: &Path,
    oid: &str,
    mode: Mode,
    compare: Option<&str>,
    file: &StashFile,
) -> Result<FileDiff, GitError> {
    let snapshot = snapshot(repo, oid, mode, compare)?;
    let mut args = snapshot.args(file.untracked)?;
    args.extend(["-p", "--", &file.path]);
    let patch = run_git(repo, &args)?;
    let mut diff = parse_diff_single(&patch, &file.path);
    diff.path.clone_from(&file.path);
    Ok(diff)
}
