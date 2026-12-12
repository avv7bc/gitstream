use std::collections::BTreeSet;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use super::error::GitError;
use super::query::run_git;

const MAX_EDIT_BYTES: usize = 1024 * 1024;

fn failure(message: impl Into<String>) -> GitError {
    GitError::CommandFailed {
        message: message.into(),
        hint: None,
    }
}

pub fn preview(repo: &Path, reference: &str) -> Result<Vec<String>, GitError> {
    if !reference.starts_with("refs/heads/") && !reference.starts_with("refs/remotes/") {
        return Err(failure("A full branch reference is required"));
    }
    run_git(repo, &["check-ref-format", reference])?;
    let drivers = crate::shell_env::command("git")
        .arg("-C")
        .arg(repo)
        .args([
            "config",
            "--name-only",
            "--get-regexp",
            r"^merge\..*\.driver$",
        ])
        .output()
        .map_err(|error| failure(format!("Could not check merge drivers: {error}")))?;
    match drivers.status.code() {
        Some(1) => {}
        Some(0) => {
            return Err(failure(
                "Preview skipped because Git has an external merge driver configured",
            ))
        }
        _ => return Err(failure(String::from_utf8_lossy(&drivers.stderr).trim())),
    }
    let output = crate::shell_env::command("git")
        .arg("-C")
        .arg(repo)
        .args([
            "-c",
            "merge.renormalize=false",
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-z",
            "HEAD",
            reference,
        ])
        .output()
        .map_err(|error| failure(format!("Could not preview merge: {error}")))?;
    match output.status.code() {
        Some(0) => Ok(Vec::new()),
        Some(1) => {
            let paths = String::from_utf8_lossy(&output.stdout)
                .split('\0')
                .skip(1)
                .filter(|path| !path.is_empty())
                .map(str::to_owned)
                .collect::<BTreeSet<_>>();
            if paths.is_empty() {
                Err(failure("Git could not identify the conflicting paths"))
            } else {
                Ok(paths.into_iter().collect())
            }
        }
        _ => Err(failure(String::from_utf8_lossy(&output.stderr).trim())),
    }
}

struct Stage<'a> {
    mode: &'a str,
    oid: &'a str,
    number: &'a str,
}

fn stages(index: &str) -> impl Iterator<Item = Stage<'_>> {
    index.split_terminator('\0').filter_map(|line| {
        let mut metadata = line.split_once('\t')?.0.split(' ');
        Some(Stage {
            mode: metadata.next()?,
            oid: metadata.next()?,
            number: metadata.next()?,
        })
    })
}

fn conflict_index(repo: &Path, file: &str) -> Result<String, GitError> {
    if file.is_empty()
        || Path::new(file)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(failure("A repository-relative file path is required"));
    }
    let index = run_git(
        repo,
        &["--literal-pathspecs", "ls-files", "-u", "-z", "--", file],
    )?;
    if index.is_empty()
        || index
            .split_terminator('\0')
            .any(|line| line.split_once('\t').map(|(_, path)| path) != Some(file))
    {
        return Err(failure("The file is no longer conflicted"));
    }
    Ok(index)
}

fn editable_path(repo: &Path, file: &str) -> Result<PathBuf, GitError> {
    let root = run_git(repo, &["rev-parse", "--show-toplevel"])?;
    let root = fs::canonicalize(root.trim_end_matches(['\r', '\n']))
        .map_err(|error| failure(format!("Could not locate repository: {error}")))?;
    let path = root.join(file);
    let parent = path
        .parent()
        .ok_or_else(|| failure("Invalid conflict path"))?;
    if fs::canonicalize(parent).ok().as_deref() != Some(parent)
        || !fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file())
    {
        return Err(failure(
            "The text editor requires a regular working-tree file",
        ));
    }
    Ok(path)
}

fn read_text(path: &Path) -> Result<String, GitError> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| {
            file.take((MAX_EDIT_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
        })
        .map_err(|error| failure(format!("Could not read the conflicted file: {error}")))?;
    if bytes.len() > MAX_EDIT_BYTES || bytes.contains(&0) {
        return Err(failure("The conflict is too large or contains binary data"));
    }
    String::from_utf8(bytes).map_err(|_| failure("The conflict is not UTF-8 text"))
}

fn revision(index: &str, text: &str) -> String {
    let mut hash = DefaultHasher::new();
    index.hash(&mut hash);
    text.hash(&mut hash);
    format!("{:016x}", hash.finish())
}

fn text_index(repo: &Path, file: &str) -> Result<String, GitError> {
    let index = conflict_index(repo, file)?;
    if stages(&index).any(|entry| !matches!(entry.mode, "100644" | "100755")) {
        return Err(failure(
            "The text editor requires regular files on all sides",
        ));
    }
    Ok(index)
}

fn base_text(repo: &Path, index: &str) -> Option<String> {
    let base = stages(index).find(|entry| entry.number == "1")?;
    let size = run_git(repo, &["cat-file", "-s", base.oid]).ok()?;
    if size.trim().parse::<usize>().ok()? > MAX_EDIT_BYTES {
        return None;
    }
    let output = crate::shell_env::command("git")
        .arg("-C")
        .arg(repo)
        .args(["cat-file", "blob", base.oid])
        .output()
        .ok()?;
    if !output.status.success() || output.stdout.contains(&0) {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

#[derive(Serialize)]
pub struct ConflictDocument {
    revision: String,
    text: String,
    base: Option<String>,
}

pub fn read_conflict(repo: &Path, file: &str) -> Result<ConflictDocument, GitError> {
    let index = text_index(repo, file)?;
    let path = editable_path(repo, file)?;
    let text = read_text(&path)?;
    Ok(ConflictDocument {
        revision: revision(&index, &text),
        text,
        base: base_text(repo, &index),
    })
}

pub fn save_conflict(repo: &Path, file: &str, expected: &str, text: &str) -> Result<(), GitError> {
    if text.len() > MAX_EDIT_BYTES || text.contains('\0') {
        return Err(failure("Resolution must be UTF-8 text up to 1 MiB"));
    }
    let index = text_index(repo, file)?;
    let path = editable_path(repo, file)?;
    let original = read_text(&path)?;
    let changed = || failure("The conflict changed. Reopen it before saving.");
    if revision(&index, &original) != expected {
        return Err(changed());
    }

    let mut random = [0; 8];
    getrandom::getrandom(&mut random)
        .map_err(|error| failure(format!("Could not create temporary file: {error}")))?;
    let temp = path.with_file_name(format!(
        ".gitstream-resolve-{:016x}",
        u64::from_ne_bytes(random)
    ));
    let mut writer = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|error| failure(format!("Could not create temporary file: {error}")))?;
    let result = (|| {
        let permissions = fs::metadata(&path)?.permissions();
        writer.write_all(text.as_bytes())?;
        writer.set_permissions(permissions)
    })();
    drop(writer);
    let result = result
        .map_err(|error| failure(format!("Could not write resolution: {error}")))
        .and_then(|_| {
            if editable_path(repo, file)? != path
                || conflict_index(repo, file)? != index
                || read_text(&path)? != original
            {
                return Err(changed());
            }
            fs::rename(&temp, &path)
                .map_err(|error| failure(format!("Could not replace the conflicted file: {error}")))
        });
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result?;
    super::mutation::run_git_mut(repo, &["--literal-pathspecs", "add", "--", file])
        .map_err(|error| failure(format!("Resolution saved, but staging failed: {error}")))?;
    Ok(())
}

pub fn resolve_side(repo: &Path, file: &str, number: u8) -> Result<(), GitError> {
    let index = conflict_index(repo, file)?;
    let (stage, flag) = if number == 2 {
        ("2", "--ours")
    } else {
        ("3", "--theirs")
    };
    let git = super::mutation::run_git_mut;
    if let Some(entry) = stages(&index).find(|entry| entry.number == stage) {
        if entry.mode == "160000" {
            return Err(failure("Resolve this submodule conflict in the submodule"));
        }
        git(repo, &["--literal-pathspecs", "checkout", flag, "--", file])?;
        git(repo, &["--literal-pathspecs", "add", "--", file])?;
    } else {
        git(repo, &["--literal-pathspecs", "rm", "-f", "--", file])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(repo: &Path, args: &[&str]) -> String {
        run_git(repo, args).unwrap()
    }

    fn repository(name: &str, file: &str, ours: &str, theirs: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("gitstream_conflicts_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir(&path).unwrap();
        git(&path, &["init", "-qb", "ours"]);
        git(&path, &["config", "user.name", "Test"]);
        git(&path, &["config", "user.email", "test@example.org"]);
        git(&path, &["config", "commit.gpgsign", "false"]);
        fs::write(path.join(file), "base\n").unwrap();
        git(&path, &["add", "--", file]);
        git(&path, &["commit", "-qm", "base"]);
        git(&path, &["branch", "theirs"]);
        fs::write(path.join(file), ours).unwrap();
        git(&path, &["commit", "-qam", "ours"]);
        git(&path, &["checkout", "-q", "theirs"]);
        fs::write(path.join(file), theirs).unwrap();
        git(&path, &["commit", "-qam", "theirs"]);
        git(&path, &["checkout", "-q", "ours"]);
        path
    }

    #[test]
    fn conflict_preview_reports_paths_without_changing_worktree_or_index() {
        let file = "file with space.txt";
        let repo = repository("preview", file, "local\n", "incoming\n");
        let before = git(&repo, &["rev-parse", "HEAD"]);
        let status = git(&repo, &["status", "--porcelain"]);

        assert_eq!(preview(&repo, "refs/heads/theirs").unwrap(), [file]);
        assert!(preview(&repo, "refs/heads/ours").unwrap().is_empty());
        assert_eq!(git(&repo, &["rev-parse", "HEAD"]), before);
        assert_eq!(git(&repo, &["status", "--porcelain"]), status);
        assert_eq!(fs::read_to_string(repo.join(file)).unwrap(), "local\n");
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn preview_does_not_run_external_merge_drivers() {
        let repo = repository("driver", "file.txt", "local\n", "incoming\n");
        fs::write(repo.join(".git/info/attributes"), "file.txt merge=custom\n").unwrap();
        git(
            &repo,
            &[
                "config",
                "merge.custom.driver",
                "echo invoked > preview-marker; exit 1",
            ],
        );
        let result = preview(&repo, "refs/heads/theirs").unwrap_err().to_string();
        assert!(result.contains("external merge driver"));
        assert!(!repo.join("preview-marker").exists());
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn conflict_editor_preserves_external_edits_and_stages_the_chosen_text() {
        let file = "resolved [one].txt";
        let repo = repository("editor", file, "local\n", "incoming\n");
        assert!(run_git(&repo, &["merge", "theirs"]).is_err());
        let original = read_conflict(&repo, file).unwrap();
        assert_eq!(original.base.as_deref(), Some("base\n"));
        assert!(original.text.contains("<<<<<<<"));
        fs::write(repo.join(file), "external editor\n").unwrap();
        assert!(save_conflict(&repo, file, &original.revision, "discarded\n").is_err());
        assert_eq!(
            fs::read_to_string(repo.join(file)).unwrap(),
            "external editor\n"
        );
        let current = read_conflict(&repo, file).unwrap();
        save_conflict(&repo, file, &current.revision, "local\nincoming\n").unwrap();
        assert_eq!(
            git(&repo, &["show", ":resolved [one].txt"]),
            "local\nincoming\n"
        );
        assert!(git(&repo, &["ls-files", "-u"]).is_empty());
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn selecting_deleted_conflict_side_stages_the_deletion() {
        let repo = repository("delete", "file.txt", "local\n", "incoming\n");
        git(&repo, &["checkout", "-q", "theirs"]);
        git(&repo, &["rm", "-q", "--", "file.txt"]);
        git(&repo, &["commit", "-qm", "deleted"]);
        git(&repo, &["checkout", "-q", "ours"]);
        assert!(run_git(&repo, &["merge", "theirs"]).is_err());
        resolve_side(&repo, "file.txt", 3).unwrap();
        assert!(!repo.join("file.txt").exists());
        assert!(git(&repo, &["ls-files", "-u"]).is_empty());
        fs::remove_dir_all(repo).unwrap();
    }
}
