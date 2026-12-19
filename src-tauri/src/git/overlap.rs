use std::collections::HashMap;
use std::path::Path;

use super::error::GitError;
use super::query::{is_full_oid, run_git};

pub fn commit_paths(
    repo: &Path,
    oids: &[String],
) -> Result<HashMap<String, Vec<String>>, GitError> {
    if oids.len() > 128 || !oids.iter().all(|oid| is_full_oid(oid)) {
        return Err(GitError::CommandFailed {
            message: "Expected up to 128 full commit object IDs".to_string(),
            hint: None,
        });
    }
    if oids.is_empty() {
        return Ok(HashMap::new());
    }

    let mut args = vec![
        "log",
        "--no-walk=unsorted",
        "--format=%x00%H",
        "--no-color",
        "--no-decorate",
        "--no-notes",
        "--no-show-signature",
        "--no-renames",
        "--diff-merges=first-parent",
        "--root",
        "--name-only",
        "-z",
    ];
    args.extend(oids.iter().map(String::as_str));
    args.push("--");
    let output = run_git(repo, &args)?;

    // An empty NUL field marks the next commit. Git adds a single LF before
    // the first name, which may itself contain a newline.
    let mut records = output.split_terminator('\0').peekable();
    let mut result = HashMap::new();
    while records.next() == Some("") {
        let Some(oid) = records.next() else { break };
        let mut paths = Vec::new();
        while records.peek().is_some_and(|field| !field.is_empty()) {
            let field = records.next().unwrap();
            let path = if paths.is_empty() {
                field.strip_prefix('\n').unwrap_or(field)
            } else {
                field
            };
            paths.push(path.to_string());
        }
        result.insert(oid.to_string(), paths);
    }
    Ok(result)
}
