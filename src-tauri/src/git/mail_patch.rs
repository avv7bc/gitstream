//! Патчи по почте: `git am` для полученных и `git format-patch` для отправляемых.
use std::path::{Path, PathBuf};

use super::error::GitError;
use super::mutation::run_git_mut;
use super::query::run_git;

fn failed(message: impl Into<String>) -> GitError {
    GitError::CommandFailed { message: message.into(), hint: None }
}

/// Отдельный каталог со случайным именем: предсказуемый путь в /tmp можно подменить.
fn temp_dir() -> Result<PathBuf, GitError> {
    let mut b = [0u8; 8];
    getrandom::getrandom(&mut b).map_err(|e| failed(e.to_string()))?;
    let id: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("gitstream-patch-{id}"));
    std::fs::create_dir(&dir).map_err(|e| failed(e.to_string()))?;
    Ok(dir)
}

fn in_progress(repo: &Path) -> Result<bool, GitError> {
    for d in ["rebase-apply", "rebase-merge"] {
        if repo.join(run_git(repo, &["rev-parse", "--git-path", d])?.trim()).exists() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Применяет патч и возвращает SHA нового HEAD. При неудаче репозиторий остаётся как был.
pub fn apply(repo: &Path, patch: &[u8]) -> Result<String, GitError> {
    // Чужой незавершённый rebase/am трогать нельзя: `am --abort` отменил бы его.
    if in_progress(repo)? {
        return Err(failed("Finish or abort the current rebase first"));
    }
    let dir = temp_dir()?;
    let file = dir.join("mail.patch");
    let result = std::fs::write(&file, patch).map_err(|e| failed(e.to_string())).and_then(|_| {
        run_git_mut(repo, &["am", "--3way", "--", &file.to_string_lossy()])
    });
    let _ = std::fs::remove_dir_all(&dir);
    if let Err(e) = result {
        if in_progress(repo)? {
            run_git_mut(repo, &["am", "--abort"])?;
        }
        return Err(e);
    }
    Ok(run_git(repo, &["rev-parse", "HEAD"])?.trim().to_string())
}

/// Файл патча для коммита. Имя даёт git: `0001-subject.patch`.
pub fn format(repo: &Path, oid: &str) -> Result<String, GitError> {
    if oid.is_empty() || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(failed("Bad commit id"));
    }
    let dir = temp_dir()?;
    let out = run_git(repo, &["format-patch", "-1", "-o", &dir.to_string_lossy(), oid])?;
    let path = out.trim().to_string();
    if path.is_empty() {
        return Err(failed("A merge commit has no patch"));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) -> String {
        let o = Command::new("git").current_dir(dir).args(args).output().unwrap();
        assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    }

    fn repo() -> PathBuf {
        let dir = temp_dir().unwrap();
        git(&dir, &["init", "-q"]);
        git(&dir, &["config", "user.email", "t@t.t"]);
        git(&dir, &["config", "user.name", "Tester"]);
        git(&dir, &["config", "commit.gpgsign", "false"]);
        fs::write(dir.join("a.txt"), "one\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-qm", "init"]);
        dir
    }

    #[test]
    fn patch_travels_between_repositories() {
        let (a, b) = (repo(), repo());
        fs::write(a.join("a.txt"), "one\ntwo\n").unwrap();
        git(&a, &["-c", "user.name=Kenji", "commit", "-qam", "Add second line"]);
        let file = format(&a, &git(&a, &["rev-parse", "HEAD"])).unwrap();
        assert!(file.ends_with("0001-Add-second-line.patch"));
        let sha = apply(&b, &fs::read(&file).unwrap()).unwrap();
        assert_eq!(git(&b, &["log", "-1", "--format=%H %an %s"]), format!("{sha} Kenji Add second line"));
        for d in [a.as_path(), b.as_path(), Path::new(&file).parent().unwrap()] {
            fs::remove_dir_all(d).unwrap();
        }
    }

    #[test]
    fn failed_patch_leaves_repository_untouched() {
        let (a, b) = (repo(), repo());
        fs::write(a.join("a.txt"), "changed\n").unwrap();
        git(&a, &["commit", "-qam", "Change"]);
        let file = format(&a, &git(&a, &["rev-parse", "HEAD"])).unwrap();
        fs::write(b.join("a.txt"), "other\n").unwrap();
        git(&b, &["commit", "-qam", "Other"]);
        let head = git(&b, &["rev-parse", "HEAD"]);
        assert!(apply(&b, &fs::read(&file).unwrap()).is_err());
        assert_eq!((git(&b, &["rev-parse", "HEAD"]), git(&b, &["status", "--porcelain"])), (head, String::new()));
        assert!(!in_progress(&b).unwrap());
        assert!(apply(&b, b"not a patch").is_err());
        assert!(!in_progress(&b).unwrap());
        for d in [a.as_path(), b.as_path(), Path::new(&file).parent().unwrap()] {
            fs::remove_dir_all(d).unwrap();
        }
    }

    #[test]
    fn someone_elses_rebase_is_not_aborted() {
        let b = repo();
        fs::create_dir(b.join(".git/rebase-apply")).unwrap();
        assert!(apply(&b, b"x").is_err());
        assert!(b.join(".git/rebase-apply").exists());
        fs::remove_dir_all(b).unwrap();
    }

    #[test]
    fn commit_id_is_not_an_option() {
        assert!(format(Path::new("."), "--output=/tmp/x").is_err());
    }
}
