use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("{message}")]
    CommandFailed {
        message: String,
        hint: Option<String>,
    },
    #[error("Authentication failed: {0}")]
    AuthenticationFailed(String),
    #[error("Authentication cancelled")]
    AuthCancelled,
    #[error("Merge conflict")]
    MergeConflict,
    #[error("Nothing to commit")]
    NothingToCommit,
    #[error("Repository not found at {0}")]
    RepoNotFound(String),
}

impl Serialize for GitError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub fn classify_git_error(stderr: &str) -> GitError {
    let s = stderr.to_lowercase();
    if s.contains("could not read username")
        || s.contains("could not read password")
        || s.contains("unable to read askpass")
        || s.contains("authentication was canceled")
    {
        // askpass-helper вернул ненулевой код — пользователь закрыл диалог.
        GitError::AuthCancelled
    } else if s.contains("authentication failed") {
        GitError::AuthenticationFailed(
            "Check credentials: run `git config credential.helper`".into(),
        )
    } else if s.contains("permission denied (publickey)") {
        GitError::AuthenticationFailed("SSH key not found. Run `ssh-add`".into())
    } else if s.contains("could not resolve host") {
        GitError::CommandFailed {
            message: stderr.trim().to_string(),
            hint: Some("Check network connection and remote URL".into()),
        }
    } else if s.contains("non-fast-forward") || s.contains("fetch first") {
        GitError::CommandFailed {
            message: stderr.trim().to_string(),
            hint: Some("Remote has new commits. Pull first, or use force push".into()),
        }
    } else if s.contains("nothing to commit") {
        GitError::NothingToCommit
    } else if s.contains("conflict") && s.contains("merge") {
        GitError::MergeConflict
    } else if s.contains("not a git repository") {
        GitError::RepoNotFound("Directory is not a git repository".into())
    } else if is_missing_program(&s) {
        // Подсказка попадает в сам текст ошибки: поле hint в UI не выводится.
        GitError::CommandFailed {
            message: format!("{}\n\n{MISSING_PROGRAM_HINT}", stderr.trim()),
            hint: None,
        }
    } else {
        GitError::CommandFailed {
            message: stderr.trim().to_string(),
            hint: None,
        }
    }
}

const MISSING_PROGRAM_HINT: &str =
    "A Git hook could not find a program it needs (for example node/npx). \
Make sure it is available in the PATH of your login shell and restart GitStream.";

/// Хук (husky, lefthook, pre-commit…) не нашёл интерпретатор/утилиту: exit 127.
/// Признаки не зависят от локали, кроме англ. «command not found».
fn is_missing_program(lower_stderr: &str) -> bool {
    lower_stderr.contains("/usr/bin/env: ")
        || lower_stderr.contains("exit status 127")
        || lower_stderr.contains("command not found")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hook_with_missing_node_gets_path_hint() {
        let stderr = "/usr/bin/env: \u{ab}node\u{bb}: No such file\nexit status 127\nNot committing merge; use 'git commit' to complete the merge.";
        let msg = classify_git_error(stderr).to_string();
        assert!(msg.contains("exit status 127"), "{msg}");
        assert!(msg.ends_with(MISSING_PROGRAM_HINT), "{msg}");
    }
}
