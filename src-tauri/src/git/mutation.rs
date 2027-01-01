use std::io::Write;
use std::path::Path;
use std::process::Stdio;

use super::error::{classify_git_error, GitError};

#[derive(serde::Deserialize)]
pub struct LineHunkSelection {
    pub raw: String,
    pub selected: Vec<usize>,
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum LineOp {
    Stage,
    Unstage,
    Discard,
}

pub(super) fn run_git_mut(repo_path: &Path, args: &[&str]) -> Result<String, GitError> {
    // Мутации инициирует человек — пишем их в Git output. Query-команды
    // (query::run_git напрямую) выполняются автоматически и не логируются.
    let result = super::query::run_git(repo_path, args);
    match &result {
        Ok(out) => crate::app_log::log_git(args, out, true),
        Err(e) => crate::app_log::log_git(args, &e.to_string(), false),
    }
    result
}

fn validate_file_path(file: &str) -> Result<(), GitError> {
    let path = std::path::Path::new(file);
    if path.is_absolute() {
        return Err(GitError::CommandFailed {
            message: format!("Absolute path not allowed: '{}'", file),
            hint: Some("Пути к файлам должны быть относительными".into()),
        });
    }
    for component in path.components() {
        if component == std::path::Component::ParentDir {
            return Err(GitError::CommandFailed {
                message: format!("Path traversal not allowed: '{}'", file),
                hint: Some("Пути должны находиться внутри репозитория".into()),
            });
        }
    }
    Ok(())
}

fn validate_ref_name(name: &str) -> Result<(), GitError> {
    if name.is_empty() {
        return Err(GitError::CommandFailed {
            message: "Ref name cannot be empty".into(),
            hint: None,
        });
    }
    if name.starts_with('-') {
        return Err(GitError::CommandFailed {
            message: format!("Invalid ref name: '{}'", name),
            hint: Some("Имена веток и тегов не могут начинаться с '-'".into()),
        });
    }
    Ok(())
}

fn validate_remote_name(name: &str) -> Result<(), GitError> {
    if name.is_empty() {
        return Err(GitError::CommandFailed {
            message: "Remote name cannot be empty".into(),
            hint: None,
        });
    }
    if name.starts_with('-') || name.contains(|c: char| c.is_whitespace() || c == '/') {
        return Err(GitError::CommandFailed {
            message: format!("Invalid remote name: '{}'", name),
            hint: Some("Имя remote не должно начинаться с '-' или содержать пробелы/'/'".into()),
        });
    }
    Ok(())
}

/// Защита от argv flag smuggling: URL не должен начинаться с '-'.
fn validate_url(url: &str) -> Result<(), GitError> {
    if url.is_empty() {
        return Err(GitError::CommandFailed {
            message: "URL cannot be empty".into(),
            hint: None,
        });
    }
    if url.starts_with('-') {
        return Err(GitError::CommandFailed {
            message: format!("Invalid URL: '{}'", url),
            hint: Some("URL не может начинаться с '-'".into()),
        });
    }
    Ok(())
}

/// Передаёт `patch` в stdin `git apply`. `reverse` — откат, `cached` — в индекс.
fn apply_patch(repo_path: &Path, patch: &str, reverse: bool, cached: bool) -> Result<(), GitError> {
    let mut args: Vec<&str> = vec!["apply", "--recount", "--whitespace=nowarn"];
    if cached {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");

    let mut child = crate::shell_env::command("git")
        .arg("-C")
        .arg(repo_path)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| GitError::CommandFailed {
            message: format!("Failed to run git apply: {}", e),
            hint: Some("Is git installed and in PATH?".into()),
        })?;

    {
        let stdin = child
            .stdin
            .as_mut()
            .ok_or_else(|| GitError::CommandFailed {
                message: "Failed to open git apply stdin".into(),
                hint: None,
            })?;
        let mut data = patch.to_string();
        if !data.ends_with('\n') {
            data.push('\n');
        }
        stdin
            .write_all(data.as_bytes())
            .map_err(|e| GitError::CommandFailed {
                message: format!("Failed to write patch: {}", e),
                hint: None,
            })?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| GitError::CommandFailed {
            message: format!("git apply failed: {}", e),
            hint: None,
        })?;

    if output.status.success() {
        Ok(())
    } else {
        Err(classify_git_error(&String::from_utf8_lossy(&output.stderr)))
    }
}

/// stage выбранного хунка: патч из unstaged-диффа → индекс.
pub fn stage_hunk(repo_path: &Path, patch: &str) -> Result<(), GitError> {
    apply_patch(repo_path, patch, false, true)
}

/// unstage выбранного хунка: патч из staged-диффа → откат в индексе.
pub fn unstage_hunk(repo_path: &Path, patch: &str) -> Result<(), GitError> {
    apply_patch(repo_path, patch, true, true)
}

/// discard выбранного хунка: патч из unstaged-диффа → откат в рабочем дереве.
pub fn discard_hunk(repo_path: &Path, patch: &str) -> Result<(), GitError> {
    apply_patch(repo_path, patch, true, false)
}

pub fn stage(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    let mut args = vec!["add", "--"];
    let file_refs: Vec<&str> = files.iter().map(|s| s.as_str()).collect();
    args.extend(file_refs);
    run_git_mut(repo_path, &args)?;
    Ok(())
}

pub fn unstage(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    let has_head = super::query::run_git(repo_path, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok();
    // До первого коммита восстанавливать индекс неоткуда.
    let mut args = if has_head {
        vec!["restore", "--staged", "--"]
    } else {
        vec!["rm", "--cached", "-f", "--"]
    };
    let file_refs: Vec<&str> = files.iter().map(|s| s.as_str()).collect();
    args.extend(file_refs);
    run_git_mut(repo_path, &args)?;
    Ok(())
}

pub fn discard(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    let mut args = vec!["restore", "--"];
    let file_refs: Vec<&str> = files.iter().map(|s| s.as_str()).collect();
    args.extend(file_refs);
    run_git_mut(repo_path, &args)?;
    Ok(())
}

/// `git rm` для tracked-файлов (удаляет с диска + стейджит удаление).
/// Сначала пробуем пакетный `git rm -- <files>`. Если пакет не прошёл
/// (например, среди файлов есть untracked), повторяем по одному: для каждого
/// файла пробуем `git rm -- <file>`; только если и одиночный вызов не прошёл —
/// удаляем файл с диска напрямую (untracked-случай). Tracked-файлы при этом
/// остаются правильно застейджены через git rm, а не просто удалены с диска.
pub fn remove(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    for f in files {
        validate_file_path(f)?;
    }
    let mut args = vec!["rm", "--"];
    let file_refs: Vec<&str> = files.iter().map(|s| s.as_str()).collect();
    args.extend(file_refs);
    if run_git_mut(repo_path, &args).is_ok() {
        return Ok(());
    }
    // Пакетный git rm не прошёл — повторяем per-file.
    for f in files {
        let single_args = vec!["rm", "--", f.as_str()];
        if run_git_mut(repo_path, &single_args).is_err() {
            // git rm не знает этот файл (untracked) — удаляем с диска.
            std::fs::remove_file(repo_path.join(f)).ok();
        }
    }
    Ok(())
}

/// Удаляет файлы только с диска (git не трогаем — tracked станет
/// "deleted, unstaged").
pub fn delete(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    for f in files {
        validate_file_path(f)?;
    }
    for f in files {
        std::fs::remove_file(repo_path.join(f)).map_err(|e| GitError::CommandFailed {
            message: format!("Failed to delete file {}: {}", f, e),
            hint: None,
        })?;
    }
    Ok(())
}

pub fn commit(repo_path: &Path, message: &str, amend: bool) -> Result<String, GitError> {
    let mut args = vec!["commit", "-m", message];
    if amend {
        args.push("--amend");
        return super::recovery::run_rewrite(repo_path, "amend", &args);
    }
    run_git_mut(repo_path, &args)
}

/// Тихо пытается настроить upstream-трекинг для ветки.
/// Перебирает все remotes, ищет совпадающую remote-ветку, устанавливает tracking.
fn try_set_upstream(repo_path: &Path, branch: &str) {
    let Ok(remotes_out) = super::query::run_git(repo_path, &["remote"]) else {
        return;
    };
    for remote in remotes_out.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let upstream = format!("{}/{}", remote, branch);
        let ref_path = format!("refs/remotes/{}", upstream);
        if super::query::run_git(repo_path, &["rev-parse", "--verify", &ref_path]).is_ok() {
            let _ = run_git_mut(repo_path, &["branch", "--set-upstream-to", &upstream, branch]);
            return;
        }
    }
}

pub fn checkout(repo_path: &Path, branch: &str) -> Result<(), GitError> {
    validate_ref_name(branch)?;
    let result = run_git_mut(repo_path, &["switch", "--", branch]);
    if result.is_ok() {
        try_set_upstream(repo_path, branch);
        return Ok(());
    }
    if let Some(local) = branch.split('/').next_back() {
        run_git_mut(repo_path, &["switch", "-c", local, branch])?;
        return Ok(());
    }
    result.map(|_| ())
}

pub fn checkout_remote(
    repo_path: &Path,
    remote_branch: &str,
    local_name: Option<&str>,
) -> Result<(), GitError> {
    validate_ref_name(remote_branch)?;
    if let Some(local) = local_name {
        validate_ref_name(local)?;
    }
    match local_name {
        Some(local) => {
            run_git_mut(
                repo_path,
                &["switch", "-c", local, "--track", remote_branch],
            )?;
        }
        None => {
            run_git_mut(repo_path, &["checkout", "--detach", remote_branch])?;
        }
    }
    Ok(())
}

pub fn merge(repo_path: &Path, branch: &str) -> Result<String, GitError> {
    validate_ref_name(branch)?;
    run_git_mut(repo_path, &["merge", "--no-overwrite-ignore", branch])
}

/// Перебазировать текущую ветку на `onto`. Конфликты разрешаются через ConflictBar.
pub fn rebase(repo_path: &Path, onto: &str) -> Result<String, GitError> {
    validate_ref_name(onto)?;
    let head = super::recovery::object_id(repo_path, "HEAD")?;
    let incoming = super::recovery::object_id(repo_path, &format!("{onto}^{{commit}}"))?;
    super::pull::check_rebase_paths(repo_path, super::pull::PullMode::Rebase, &head, &incoming)?;
    // Undo restores the current branch and cannot rewind other stacked branches.
    super::recovery::run_rewrite(
        repo_path,
        "rebase",
        &["-c", "core.editor=true", "-c", "rebase.updateRefs=false", "rebase", onto],
    )
}

/// Разрешить конфликт в файлах в пользу нашей (`--ours`) версии и пометить resolved.
pub fn accept_ours(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    files
        .iter()
        .try_for_each(|file| super::conflicts::resolve_side(repo_path, file, 2))
}

/// Разрешить конфликт в файлах в пользу их (`--theirs`) версии и пометить resolved.
pub fn accept_theirs(repo_path: &Path, files: &[String]) -> Result<(), GitError> {
    files
        .iter()
        .try_for_each(|file| super::conflicts::resolve_side(repo_path, file, 3))
}

/// Прервать незавершённую операцию по состоянию репозитория.
pub fn op_abort(repo_path: &Path, state: &str) -> Result<(), GitError> {
    let args: &[&str] = match state {
        "rebasing" => &["rebase", "--abort"],
        "cherry-picking" => &["cherry-pick", "--abort"],
        "reverting" => &["revert", "--abort"],
        _ => &["merge", "--abort"],
    };
    run_git_mut(repo_path, args)?;
    Ok(())
}

/// Продолжить незавершённую операцию (после разрешения конфликтов).
pub fn op_continue(repo_path: &Path, state: &str) -> Result<(), GitError> {
    // GIT_EDITOR=true — не открываем редактор для сообщения.
    let args: Vec<&str> = match state {
        "rebasing" => vec!["-c", "core.editor=true", "rebase", "--continue"],
        "cherry-picking" => vec!["-c", "core.editor=true", "cherry-pick", "--continue"],
        "reverting" => vec!["-c", "core.editor=true", "revert", "--continue"],
        _ => vec!["commit", "--no-edit"],
    };
    let before = if state == "rebasing" {
        super::recovery::continuing_rebase(repo_path)
    } else {
        None
    };
    run_git_mut(repo_path, &args)?;
    if let Some((branch, head)) = before {
        super::recovery::record_rewrite(repo_path, "rebase", &branch, &head);
    }
    Ok(())
}

/// `mode`: "soft" | "mixed" | "hard".
pub fn reset(repo_path: &Path, oid: &str, mode: &str) -> Result<(), GitError> {
    let flag = match mode {
        "soft" => "--soft",
        "hard" => "--hard",
        _ => "--mixed",
    };
    run_git_mut(repo_path, &["reset", flag, oid])?;
    Ok(())
}

pub fn squash(repo_path: &Path, oids: &[String], message: &str) -> Result<(), GitError> {
    if oids.len() < 2 {
        return Err(GitError::CommandFailed {
            message: "Need at least 2 commits to squash".into(),
            hint: None,
        });
    }
    let oldest = oids.last().unwrap();
    // resolve parent of the oldest commit
    use super::query::run_git;
    let parent_raw = run_git(repo_path, &["rev-parse", &format!("{}^", oldest)])?;
    let parent = parent_raw.trim();
    run_git_mut(repo_path, &["reset", "--soft", parent])?;
    run_git_mut(repo_path, &["commit", "-m", message])?;
    Ok(())
}

/// Returns the new commit oid (amend/rebase creates a new hash).
pub fn reword_commit(repo_path: &Path, oid: &str, new_message: &str) -> Result<String, GitError> {
    use super::query::run_git;

    let head_raw = run_git(repo_path, &["rev-parse", "HEAD"])?;
    let head = head_raw.trim();
    let is_head = head.starts_with(oid) || oid.starts_with(head);

    if is_head {
        commit(repo_path, new_message, true)?;
        let new_oid = run_git(repo_path, &["rev-parse", "HEAD"])?;
        return Ok(new_oid.trim().to_string());
    }

    // Resolve the parent oid (unchanged after rebase) so we can find the new commit later.
    let parent_raw = run_git(repo_path, &["rev-parse", &format!("{}^", oid)])?;
    let parent_oid = parent_raw.trim().to_string();
    super::pull::check_rebase_paths(repo_path, super::pull::PullMode::Rebase, head, &parent_oid)?;

    let tmp = std::env::temp_dir();
    let pid = std::process::id();

    let msg_path = tmp.join(format!("gs_msg_{}.txt", pid));
    std::fs::write(&msg_path, new_message).map_err(|e| GitError::CommandFailed {
        message: format!("write temp file: {}", e),
        hint: None,
    })?;

    // Sequence editor: change first "pick" line to "reword"
    let seq_path = tmp.join(format!("gs_seq_{}.sh", pid));
    std::fs::write(&seq_path, b"#!/bin/sh\nsed -i '1s/^pick/reword/' \"$1\"\n").map_err(|e| {
        GitError::CommandFailed {
            message: format!("write seq script: {}", e),
            hint: None,
        }
    })?;
    make_script_executable(&seq_path)?;

    // Editor: copy the pre-written message into the file git passes
    let ed_path = tmp.join(format!("gs_ed_{}.sh", pid));
    let ed_content = format!("#!/bin/sh\ncp '{}' \"$1\"\n", msg_path.display());
    std::fs::write(&ed_path, ed_content.as_bytes()).map_err(|e| GitError::CommandFailed {
        message: format!("write editor script: {}", e),
        hint: None,
    })?;
    make_script_executable(&ed_path)?;

    let before = super::recovery::rewrite_start(repo_path);
    let out = crate::shell_env::command("git")
        .current_dir(repo_path)
        .env("GIT_SEQUENCE_EDITOR", &seq_path)
        .env("GIT_EDITOR", &ed_path)
        .args(["-c", "rebase.updateRefs=false", "rebase", "-i", &format!("{}^", oid)])
        .output()
        .map_err(|e| GitError::CommandFailed {
            message: format!("Failed to run git: {}", e),
            hint: None,
        })?;

    let _ = std::fs::remove_file(&msg_path);
    let _ = std::fs::remove_file(&seq_path);
    let _ = std::fs::remove_file(&ed_path);

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        return Err(classify_git_error(&stderr));
    }
    if let Some((branch, head)) = before {
        super::recovery::record_rewrite(repo_path, "rebase", &branch, &head);
    }

    // Find the rewrapped commit: oldest commit reachable from HEAD but not from parent_oid.
    let range = format!("{}..HEAD", parent_oid);
    let log_raw = run_git(
        repo_path,
        &["log", "--format=%H", "--ancestry-path", &range],
    )?;
    let new_oid = log_raw.lines().last().unwrap_or("").trim().to_string();
    Ok(new_oid)
}

#[cfg(unix)]
fn make_script_executable(path: &std::path::Path) -> Result<(), GitError> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).map_err(|e| {
        GitError::CommandFailed {
            message: format!("chmod: {}", e),
            hint: None,
        }
    })
}

#[cfg(not(unix))]
fn make_script_executable(_path: &std::path::Path) -> Result<(), GitError> {
    Ok(()) // Windows doesn't use executable bits; Git for Windows runs .sh via its bundled shell
}

pub fn revert(repo_path: &Path, oid: &str, no_commit: bool) -> Result<(), GitError> {
    let mut args: Vec<&str> = vec!["revert", "--no-edit"];
    if no_commit {
        args.push("--no-commit");
    }
    args.push(oid);
    run_git_mut(repo_path, &args)?;
    Ok(())
}

pub fn cherry_pick(repo_path: &Path, oid: &str) -> Result<(), GitError> {
    run_git_mut(repo_path, &["cherry-pick", oid])?;
    Ok(())
}

fn stash_ref(index: usize) -> String {
    format!("stash@{{{}}}", index)
}

pub fn stash_save(
    repo_path: &Path,
    message: Option<&str>,
    include_untracked: bool,
) -> Result<(), GitError> {
    let _guard = super::pull::lock_stashes(repo_path)?;
    let mut args: Vec<&str> = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if let Some(msg) = message {
        if !msg.is_empty() {
            args.push("-m");
            args.push(msg);
        }
    }
    run_git_mut(repo_path, &args)?;
    Ok(())
}

pub fn stash_apply(repo_path: &Path, index: usize) -> Result<(), GitError> {
    let _guard = super::pull::lock_stashes(repo_path)?;
    run_git_mut(repo_path, &["stash", "apply", &stash_ref(index)])?;
    Ok(())
}

pub fn stash_pop(repo_path: &Path, index: usize) -> Result<(), GitError> {
    let _guard = super::pull::lock_stashes(repo_path)?;
    run_git_mut(repo_path, &["stash", "pop", &stash_ref(index)])?;
    Ok(())
}

pub fn stash_drop(repo_path: &Path, index: usize) -> Result<(), GitError> {
    let _guard = super::pull::lock_stashes(repo_path)?;
    run_git_mut(repo_path, &["stash", "drop", &stash_ref(index)])?;
    Ok(())
}

pub fn create_branch(
    repo_path: &Path,
    name: &str,
    start_point: Option<&str>,
    checkout: bool,
) -> Result<(), GitError> {
    validate_ref_name(name)?;
    if let Some(sp) = start_point {
        if !sp.is_empty() {
            validate_ref_name(sp)?;
        }
    }
    let mut args: Vec<&str> = if checkout {
        vec!["switch", "-c", name]
    } else {
        vec!["branch", name]
    };
    if let Some(sp) = start_point {
        if !sp.is_empty() {
            args.push(sp);
        }
    }
    run_git_mut(repo_path, &args)?;
    Ok(())
}

pub fn rename_branch(repo_path: &Path, old_name: &str, new_name: &str) -> Result<(), GitError> {
    validate_ref_name(old_name)?;
    validate_ref_name(new_name)?;
    run_git_mut(repo_path, &["branch", "-m", old_name, new_name])?;
    Ok(())
}

pub fn delete_branch(repo_path: &Path, branch: &str, force: bool) -> Result<(), GitError> {
    validate_ref_name(branch)?;
    let flag = if force { "-D" } else { "-d" };
    let backup = super::recovery::back_up_branch(repo_path, branch)?;
    if let Err(error) = run_git_mut(repo_path, &["branch", flag, branch]) {
        let _ = run_git_mut(repo_path, &["update-ref", "-d", &backup]);
        return Err(error);
    }
    Ok(())
}

pub fn create_tag(
    repo_path: &Path,
    name: &str,
    message: Option<&str>,
    target: Option<&str>,
    force: bool,
) -> Result<(), GitError> {
    validate_ref_name(name)?;
    let mut args: Vec<&str> = vec!["tag"];
    if force {
        args.push("-f");
    }
    if let Some(msg) = message {
        args.push("-a");
        args.push("-m");
        args.push(msg);
    }
    args.push(name);
    if let Some(t) = target {
        args.push(t);
    }
    run_git_mut(repo_path, &args)?;
    Ok(())
}

pub fn delete_tag(repo_path: &Path, name: &str) -> Result<(), GitError> {
    validate_ref_name(name)?;
    run_git_mut(repo_path, &["tag", "-d", name])?;
    Ok(())
}

// --prune затрагивает все назначения fetch-refspec, даже refs/tags/* или
// refs/heads/* в зеркале. Автоматически чистим только remote-tracking ветки.
fn can_auto_prune(repo: &Path, remote: Option<&str>) -> bool {
    let Ok(specs) = super::query::run_git(
        repo,
        &["config", "--null", "--get-regexp", r"^remote\..+\.fetch$"],
    ) else {
        return false;
    };
    let mut matched = false;
    for entry in specs.split_terminator('\0') {
        // git config --null разделяет ключ и значение переводом строки.
        let Some((name, spec)) = entry
            .strip_prefix("remote.")
            .and_then(|s| s.split_once(".fetch\n"))
        else {
            return false;
        };
        if remote.is_some_and(|r| r != name) || spec.starts_with('^') {
            continue;
        }
        let Some((src, dst)) = spec.trim_start_matches('+').split_once(':') else {
            return false;
        };
        if !src.starts_with("refs/heads/") || !dst.starts_with(&format!("refs/remotes/{name}/")) {
            return false;
        }
        matched = true;
    }
    matched
}

// None — Fetch all. Явный Fetch (prune) применяет настройки Git для всех
// refspec, синхронизация тегов дополнительно запрашивает --force и --prune-tags.
pub fn fetch_args(
    repo: &Path,
    remote: Option<&str>,
    explicit_prune: bool,
    force: bool,
    prune_tags: bool,
) -> Vec<String> {
    let mut args = vec!["fetch".to_string()];
    if remote.is_none() {
        args.push("--all".to_string());
    }
    args.push("--tags".to_string());
    if force {
        args.push("--force".to_string());
    }
    if explicit_prune || prune_tags {
        args.push("--prune".to_string());
        if prune_tags {
            args.push("--prune-tags".to_string());
        }
    } else if can_auto_prune(repo, remote) {
        // Не включать удаление локальных тегов через fetch.pruneTags при автоочистке.
        args.push("--prune".to_string());
        args.push("--no-prune-tags".to_string());
    }
    if let Some(remote) = remote {
        args.push(remote.to_string());
    }
    args
}

pub fn add_remote(repo_path: &Path, name: &str, url: &str) -> Result<(), GitError> {
    validate_remote_name(name)?;
    validate_url(url)?;
    run_git_mut(repo_path, &["remote", "add", name, url])?;
    Ok(())
}

/// Включает git credential helper глобально, если он ещё не настроен. Идемпотентно:
/// существующий helper не трогаем. Дефолт зависит от платформы. Нужно, чтобы
/// введённые через askpass credentials сохранялись между операциями (git сам
/// вызывает helper'у `store`/`approve` после успеха).
pub fn ensure_credential_helper() -> Result<(), GitError> {
    let run = |args: &[&str]| {
        crate::shell_env::command("git")
            .args(args)
            .output()
            .map_err(|e| GitError::CommandFailed {
                message: format!("Failed to run git: {}", e),
                hint: Some("Is git installed and in PATH?".into()),
            })
    };

    let existing = run(&["config", "--global", "--get", "credential.helper"])?;
    // `git config --get` выходит с кодом 1, если ключа нет — это не ошибка.
    if existing.status.success()
        && !String::from_utf8_lossy(&existing.stdout).trim().is_empty()
    {
        return Ok(());
    }

    let helper = if cfg!(target_os = "macos") {
        "osxkeychain"
    } else if cfg!(target_os = "windows") {
        "manager"
    } else {
        // Linux: cache держит секрет в памяти демона (по умолчанию ~15 мин).
        // Постоянное хранилище (libsecret) — за рамками 0.9.8.
        "cache"
    };

    let out = run(&["config", "--global", "credential.helper", helper])?;
    if out.status.success() {
        Ok(())
    } else {
        Err(classify_git_error(&String::from_utf8_lossy(&out.stderr)))
    }
}

pub fn remove_remote(repo_path: &Path, name: &str) -> Result<(), GitError> {
    validate_remote_name(name)?;
    run_git_mut(repo_path, &["remote", "remove", name])?;
    Ok(())
}

pub fn rename_remote(repo_path: &Path, old_name: &str, new_name: &str) -> Result<(), GitError> {
    validate_remote_name(old_name)?;
    validate_remote_name(new_name)?;
    run_git_mut(repo_path, &["remote", "rename", old_name, new_name])?;
    Ok(())
}

pub fn set_remote_url(repo_path: &Path, name: &str, url: &str) -> Result<(), GitError> {
    validate_remote_name(name)?;
    validate_url(url)?;
    run_git_mut(repo_path, &["remote", "set-url", name, url])?;
    Ok(())
}

/// Устанавливает upstream для ветки; `upstream = None`/пусто — снимает трекинг.
pub fn set_branch_upstream(
    repo_path: &Path,
    branch: &str,
    upstream: Option<&str>,
) -> Result<(), GitError> {
    validate_ref_name(branch)?;
    match upstream {
        Some(u) if !u.is_empty() => {
            validate_ref_name(u)?;
            run_git_mut(repo_path, &["branch", "--set-upstream-to", u, branch])?;
        }
        _ => {
            run_git_mut(repo_path, &["branch", "--unset-upstream", branch])?;
        }
    }
    Ok(())
}

// force ⇒ `--force-with-lease`, а не `--force`: лизинг откажет, если на remote
// с момента нашего fetch появились чужие коммиты — защита от перезаписи чужой
// работы. Для нового upstream (ветки ещё нет на remote) лизинг не мешает.
pub fn push_args(remote: &str, branch: &str, force: bool) -> Vec<String> {
    if force {
        vec![
            "push".into(),
            "--force-with-lease".into(),
            "--set-upstream".into(),
            remote.into(),
            branch.into(),
        ]
    } else {
        vec!["push".into(), "--set-upstream".into(), remote.into(), branch.into()]
    }
}

pub fn push_branch_args(remote: &str, branch: &str, force: bool) -> Vec<String> {
    if force {
        vec![
            "push".into(),
            "--force-with-lease".into(),
            "--set-upstream".into(),
            remote.into(),
            branch.into(),
        ]
    } else {
        vec!["push".into(), "--set-upstream".into(), remote.into(), branch.into()]
    }
}

/// Сохраняет текущую вершину remote-tracking ветки в локальный backup-ref
/// `refs/gitstream/backup/<branch>` перед force-push. Если force-with-lease
/// перезапишет коммит на remote, его всегда можно восстановить из этого ref'а.
/// Ошибка не критична (нечего сохранять) — просто логируется.
pub fn backup_remote_tip(repo_path: &Path, remote: &str, branch: &str) {
    let remote_ref = format!("{}/{}", remote, branch);
    let oid = match super::query::run_git(repo_path, &["rev-parse", "--verify", "--quiet", &remote_ref]) {
        Ok(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => return,
    };
    let backup = format!("refs/gitstream/backup/{}", branch);
    let _ = run_git_mut(repo_path, &["update-ref", &backup, &oid]);
}

// force ⇒ `--force` (только при не-delete): перемещение уже опубликованного тега
// на другой коммit — не fast-forward, поэтому без --force git отклоняет push.
// Для тегов нет remote-tracking ref, на который мог бы опереться --force-with-lease,
// поэтому здесь честный --force; вызывающий обязан подтвердить действие в UI.
pub fn push_tag_args(remote: &str, name: &str, delete: bool, force: bool) -> Vec<String> {
    let refspec = if delete {
        format!(":refs/tags/{}", name)
    } else {
        format!("refs/tags/{}", name)
    };
    let mut args = vec!["push".to_string()];
    if force && !delete {
        args.push("--force".to_string());
    }
    args.push(remote.to_string());
    args.push(refspec);
    args
}

pub fn delete_remote_branch_args(remote: &str, branch: &str) -> Vec<String> {
    // С коротким именем Git может удалить одноимённый тег, если ветка уже исчезла.
    // Полный ref позволяет Git также убрать устаревшую remote-tracking ссылку.
    vec![
        "push".into(),
        remote.into(),
        "--delete".into(),
        format!("refs/heads/{branch}"),
    ]
}

/// Разбирает заголовок хунка "@@ -a,b +c,d @@ tail".
/// Возвращает (old_start, new_start, tail) — где tail включает ведущий пробел.
fn parse_hunk_header(h: &str) -> Option<(usize, usize, String)> {
    let rest = h.strip_prefix("@@ ")?;
    let close = rest.find(" @@")?;
    let ranges = &rest[..close];
    let tail = &rest[close + 3..];
    let mut it = ranges.split(' ');
    let old = it.next()?;
    let new = it.next()?;
    let old_start: usize = old
        .trim_start_matches('-')
        .split(',')
        .next()?
        .parse()
        .ok()?;
    let new_start: usize = new
        .trim_start_matches('+')
        .split(',')
        .next()?
        .parse()
        .ok()?;
    Some((old_start, new_start, tail.to_string()))
}

/// Пересобирает один хунк, оставляя только выбранные изменённые (+/-) строки.
/// `selected` — 0-based порядковые номера +/- строк тела хунка (в порядке raw).
/// Невыбранные '-' превращаются в контекст, невыбранные '+' выбрасываются.
/// Возвращает None, если в результате не осталось ни одной +/- строки.
fn rebuild_hunk(raw: &str, selected: &[usize]) -> Option<String> {
    let mut lines = raw.split('\n');
    let header = lines.next()?;
    let (old_start, new_start, tail) = parse_hunk_header(header)?;

    let sel: std::collections::HashSet<usize> = selected.iter().copied().collect();
    let mut body = String::new();
    let mut old_count = 0usize;
    let mut new_count = 0usize;
    let mut changed_ord = 0usize;
    let mut kept_any = false;
    let mut last_kept = false;

    for line in lines {
        if line.is_empty() {
            continue; // хвостовой пустой элемент после последнего '\n'
        }
        let tag = line.as_bytes()[0] as char;
        match tag {
            ' ' => {
                body.push_str(line);
                body.push('\n');
                old_count += 1;
                new_count += 1;
                last_kept = true;
            }
            '-' => {
                let is_sel = sel.contains(&changed_ord);
                changed_ord += 1;
                old_count += 1;
                if is_sel {
                    body.push_str(line);
                    body.push('\n');
                    kept_any = true;
                    last_kept = true;
                } else {
                    body.push(' ');
                    body.push_str(&line[1..]);
                    body.push('\n');
                    new_count += 1;
                    last_kept = true;
                }
            }
            '+' => {
                let is_sel = sel.contains(&changed_ord);
                changed_ord += 1;
                if is_sel {
                    body.push_str(line);
                    body.push('\n');
                    new_count += 1;
                    kept_any = true;
                    last_kept = true;
                } else {
                    last_kept = false;
                }
            }
            '\\' => {
                if last_kept {
                    body.push_str(line);
                    body.push('\n');
                }
            }
            _ => {
                // Недостижимо для корректного unified diff (строки тела
                // начинаются с ' '/'+'/'-'/'\\'); счётчики намеренно не трогаем.
                body.push_str(line);
                body.push('\n');
                last_kept = true;
            }
        }
    }

    if !kept_any {
        return None;
    }

    let new_header = format!(
        "@@ -{},{} +{},{} @@{}",
        old_start, old_count, new_start, new_count, tail
    );
    Some(format!("{}\n{}", new_header, body))
}

/// Собирает частичный патч: file_header + непустые пересобранные хунки.
/// None, если ни в одном хунке ничего не выбрано.
fn build_partial_patch(file_header: &str, hunks: &[LineHunkSelection]) -> Option<String> {
    let mut out = String::new();
    let mut any = false;
    for h in hunks {
        if let Some(rebuilt) = rebuild_hunk(&h.raw, &h.selected) {
            out.push_str(&rebuilt);
            any = true;
        }
    }
    if !any {
        return None;
    }
    Some(format!("{}{}", file_header, out))
}

/// Применяет выбранные строки. Трансформация хунка одинакова для всех op —
/// различаются только флаги git apply.
pub fn apply_lines(
    repo_path: &Path,
    file_header: &str,
    hunks: &[LineHunkSelection],
    op: LineOp,
) -> Result<(), GitError> {
    let patch = match build_partial_patch(file_header, hunks) {
        Some(p) => p,
        None => return Ok(()),
    };
    let (reverse, cached) = match op {
        LineOp::Stage => (false, true),
        LineOp::Unstage => (true, true),
        LineOp::Discard => (true, false),
    };
    apply_patch(repo_path, &patch, reverse, cached)
}

/// Инициализирует новый git-репозиторий в указанной (существующей) папке.
pub fn init(repo_path: &Path) -> Result<(), GitError> {
    run_git_mut(repo_path, &["init"])?;
    Ok(())
}

/// Аргументы для `git clone -- <url> <dest>`. `--` отделяет опции от
/// позиционных аргументов, чтобы url/dest не могли протащить флаг
/// (argv flag smuggling). Прогресс стримится через `run_network_git`.
pub fn clone_args(url: &str, dest: &str) -> Vec<String> {
    vec![
        "clone".to_string(),
        "--".to_string(),
        url.to_string(),
        dest.to_string(),
    ]
}

#[cfg(test)]
mod tag_tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    fn temp_repo() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "gitstream_tag_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let run = |args: &[&str]| {
            Command::new("git")
                .current_dir(&dir)
                .args(args)
                .output()
                .unwrap();
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t.t"]);
        run(&["config", "user.name", "t"]);
        fs::write(dir.join("a.txt"), "hello").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "init"]);
        dir
    }

    fn list_tags(dir: &std::path::Path) -> String {
        let out = Command::new("git")
            .current_dir(dir)
            .args(["tag", "-l"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    #[test]
    fn creates_lightweight_tag() {
        let dir = temp_repo();
        create_tag(&dir, "v1.0", None, None, false).unwrap();
        assert!(list_tags(&dir).contains("v1.0"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn creates_annotated_tag_with_message() {
        let dir = temp_repo();
        create_tag(&dir, "v2.0", Some("release two"), None, false).unwrap();
        let out = Command::new("git")
            .current_dir(&dir)
            .args(["cat-file", "-t", "v2.0"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "tag");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn force_overwrites_existing_tag() {
        let dir = temp_repo();
        create_tag(&dir, "v1.0", None, None, false).unwrap();
        assert!(create_tag(&dir, "v1.0", None, None, false).is_err());
        create_tag(&dir, "v1.0", None, None, true).unwrap();
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deletes_tag() {
        let dir = temp_repo();
        create_tag(&dir, "v1.0", None, None, false).unwrap();
        delete_tag(&dir, "v1.0").unwrap();
        assert!(!list_tags(&dir).contains("v1.0"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remove_tracked_file_stages_deletion() {
        let dir = temp_repo();
        remove(&dir, &["a.txt".to_string()]).unwrap();
        assert!(!dir.join("a.txt").exists());
        let out = Command::new("git")
            .current_dir(&dir)
            .args(["status", "--porcelain"])
            .output()
            .unwrap();
        // staged deletion -> "D  a.txt"
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "D  a.txt");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remove_untracked_file_falls_back_to_disk_delete() {
        let dir = temp_repo();
        fs::write(dir.join("u.txt"), "x").unwrap();
        remove(&dir, &["u.txt".to_string()]).unwrap();
        assert!(!dir.join("u.txt").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remove_mixed_tracked_and_untracked_batch() {
        let dir = temp_repo();
        fs::write(dir.join("u.txt"), "x").unwrap();
        remove(&dir, &["a.txt".to_string(), "u.txt".to_string()]).unwrap();
        assert!(!dir.join("a.txt").exists());
        assert!(!dir.join("u.txt").exists());
        let out = Command::new("git")
            .current_dir(&dir)
            .args(["status", "--porcelain"])
            .output()
            .unwrap();
        // tracked a.txt -> staged deletion "D  a.txt"; untracked u.txt -> gone, no entry
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "D  a.txt");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn delete_removes_file_from_disk_only() {
        let dir = temp_repo();
        delete(&dir, &["a.txt".to_string()]).unwrap();
        assert!(!dir.join("a.txt").exists());
        let out = Command::new("git")
            .current_dir(&dir)
            .args(["status", "--porcelain"])
            .output()
            .unwrap();
        // unstaged deletion -> " D a.txt"
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "D a.txt");
        fs::remove_dir_all(&dir).ok();
    }

    fn repo_with_origin() -> std::path::PathBuf {
        let dir = temp_repo();
        let git = |args: &[&str]| crate::git::query::run_git(&dir, args).unwrap();
        git(&["config", "fetch.prune", "false"]);
        git(&["init", "--bare", "origin.git"]);
        git(&["remote", "add", "origin", "./origin.git"]);
        git(&[
            "push",
            "origin",
            "HEAD:refs/heads/live",
            "HEAD:refs/heads/old",
        ]);
        git(&["-C", "origin.git", "update-ref", "-d", "refs/heads/old"]);
        dir
    }

    fn run_args(dir: &Path, args: Vec<String>) {
        let args: Vec<_> = args.iter().map(String::as_str).collect();
        crate::git::query::run_git(dir, &args).unwrap();
    }

    #[test]
    fn fetch_prunes_stale_tracking_branches_only_on_the_fetched_remote() {
        let dir = repo_with_origin();
        let git = |args: &[&str]| crate::git::query::run_git(&dir, args).unwrap();
        git(&["branch", "old"]);
        git(&["tag", "local-only"]);
        git(&["config", "fetch.pruneTags", "true"]);
        git(&["remote", "add", "second", "./origin.git"]);
        git(&["update-ref", "refs/remotes/second/old", "HEAD"]);
        let remote_branches = || {
            let mut names = crate::git::query::branches(&dir)
                .unwrap()
                .into_iter()
                .filter(|b| b.is_remote)
                .map(|b| b.name)
                .collect::<Vec<_>>();
            names.sort();
            names
        };
        assert_eq!(
            remote_branches(),
            ["origin/live", "origin/old", "second/old"]
        );
        run_args(&dir, fetch_args(&dir, Some("origin"), false, false, false));
        assert_eq!(remote_branches(), ["origin/live", "second/old"]);
        run_args(&dir, fetch_args(&dir, None, false, false, false));
        assert_eq!(remote_branches(), ["origin/live", "second/live"]);
        git(&["show-ref", "--verify", "refs/heads/old"]);
        git(&["show-ref", "--verify", "refs/tags/local-only"]);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ordinary_fetch_does_not_prune_custom_tag_refspecs() {
        let dir = repo_with_origin();
        let git = |args: &[&str]| crate::git::query::run_git(&dir, args).unwrap();
        git(&["tag", "local-only"]);
        git(&[
            "config",
            "--add",
            "remote.origin.fetch",
            "+refs/tags/*:refs/tags/*",
        ]);
        run_args(&dir, fetch_args(&dir, Some("origin"), false, false, false));
        run_args(&dir, fetch_args(&dir, None, false, false, false));
        git(&["show-ref", "--verify", "refs/tags/local-only"]);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deleting_an_already_missing_remote_branch_clears_its_tracking_ref() {
        let dir = repo_with_origin();
        run_args(&dir, delete_remote_branch_args("origin", "old"));
        let branches = crate::git::query::branches(&dir).unwrap();
        assert!(!branches.iter().any(|b| b.name == "origin/old"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deleting_a_stale_remote_branch_preserves_the_same_named_remote_tag() {
        let dir = repo_with_origin();
        let git = |args: &[&str]| crate::git::query::run_git(&dir, args).unwrap();
        git(&["-C", "origin.git", "tag", "old", "refs/heads/live"]);
        run_args(&dir, delete_remote_branch_args("origin", "old"));
        git(&["-C", "origin.git", "show-ref", "--verify", "refs/tags/old"]);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn fetch_args_explicit_prune() {
        assert_eq!(
            fetch_args(Path::new("."), Some("origin"), true, false, false),
            vec!["fetch", "--tags", "--prune", "origin"]
        );
    }

    #[test]
    fn fetch_args_force_and_prune_tags() {
        // force ⇒ --force; prune_tags ⇒ --prune + --prune-tags даже без явного prune.
        assert_eq!(
            fetch_args(Path::new("."), Some("origin"), false, true, true),
            vec!["fetch", "--tags", "--force", "--prune", "--prune-tags", "origin"]
        );
        assert_eq!(
            fetch_args(Path::new("."), None, false, true, true),
            vec!["fetch", "--all", "--tags", "--force", "--prune", "--prune-tags"]
        );
    }

    #[test]
    fn push_args_force_toggle() {
        assert_eq!(
            push_args("origin", "main", false),
            vec!["push", "--set-upstream", "origin", "main"]
        );
        assert_eq!(
            push_args("origin", "main", true),
            vec!["push", "--force-with-lease", "--set-upstream", "origin", "main"]
        );
    }

    #[test]
    fn push_branch_args_force_toggle() {
        assert_eq!(
            push_branch_args("origin", "main", false),
            vec!["push", "--set-upstream", "origin", "main"]
        );
        assert_eq!(
            push_branch_args("origin", "main", true),
            vec!["push", "--force-with-lease", "--set-upstream", "origin", "main"]
        );
    }

    #[test]
    fn push_tag_args_delete_toggle() {
        assert_eq!(
            push_tag_args("origin", "v1.0", false, false),
            vec!["push", "origin", "refs/tags/v1.0"]
        );
        assert_eq!(
            push_tag_args("origin", "v1.0", true, false),
            vec!["push", "origin", ":refs/tags/v1.0"]
        );
    }

    #[test]
    fn push_tag_args_force() {
        // force при создании/перемещении ⇒ --force.
        assert_eq!(
            push_tag_args("origin", "v1.0", false, true),
            vec!["push", "--force", "origin", "refs/tags/v1.0"]
        );
        // force при удалении игнорируется (удаление и так не fast-forward-зависимо).
        assert_eq!(
            push_tag_args("origin", "v1.0", true, true),
            vec!["push", "origin", ":refs/tags/v1.0"]
        );
    }

}

#[cfg(test)]
mod partial_line_tests {
    use super::*;
    use std::fs;
    use std::process::Command as ProcCommand;

    #[test]
    fn parses_header_with_section_tail() {
        let (os, ns, tail) = parse_hunk_header("@@ -12,7 +12,8 @@ fn foo()").unwrap();
        assert_eq!(os, 12);
        assert_eq!(ns, 12);
        assert_eq!(tail, " fn foo()");
    }

    #[test]
    fn parses_header_without_counts_and_tail() {
        let (os, ns, tail) = parse_hunk_header("@@ -1 +1 @@").unwrap();
        assert_eq!(os, 1);
        assert_eq!(ns, 1);
        assert_eq!(tail, "");
    }

    #[test]
    fn rebuild_keeps_only_selected_added_line() {
        let raw = "@@ -1,1 +1,3 @@\n ctx\n+A\n+B\n";
        let out = rebuild_hunk(raw, &[0]).unwrap();
        assert_eq!(out, "@@ -1,1 +1,2 @@\n ctx\n+A\n");
    }

    #[test]
    fn rebuild_unselected_removal_becomes_context() {
        let raw = "@@ -1,3 +1,1 @@\n ctx\n-X\n-Y\n";
        let out = rebuild_hunk(raw, &[1]).unwrap();
        assert_eq!(out, "@@ -1,3 +1,2 @@\n ctx\n X\n-Y\n");
    }

    #[test]
    fn rebuild_returns_none_when_nothing_selected() {
        let raw = "@@ -1,1 +1,2 @@\n ctx\n+A\n";
        assert!(rebuild_hunk(raw, &[]).is_none());
    }

    #[test]
    fn rebuild_no_newline_marker_follows_kept_line() {
        let raw = "@@ -0,0 +1,1 @@\n+A\n\\ No newline at end of file\n";
        let out = rebuild_hunk(raw, &[0]).unwrap();
        assert_eq!(out, "@@ -0,0 +1,1 @@\n+A\n\\ No newline at end of file\n");
    }

    #[test]
    fn rebuild_no_newline_marker_dropped_with_unselected_line() {
        let raw = "@@ -1,1 +1,2 @@\n ctx\n+A\n\\ No newline at end of file\n";
        assert!(rebuild_hunk(raw, &[]).is_none());
    }

    #[test]
    fn rebuild_no_newline_marker_kept_after_unselected_removal() {
        // -X (ord 0) не выбрана → контекст; +A (ord 1) выбрана → результат Some.
        // Маркер "\ No newline" относится к -X-as-context и должен сохраниться.
        let raw = "@@ -1,2 +1,2 @@\n ctx\n-X\n\\ No newline at end of file\n+A\n";
        let out = rebuild_hunk(raw, &[1]).unwrap();
        // Невыбранное -X стало контекстом → новая сторона выросла до 3 строк.
        assert_eq!(
            out,
            "@@ -1,2 +1,3 @@\n ctx\n X\n\\ No newline at end of file\n+A\n"
        );
    }

    #[test]
    fn rebuild_preserves_header_tail() {
        let raw = "@@ -10,2 +10,3 @@ fn foo()\n ctx\n+A\n ctx2\n";
        let out = rebuild_hunk(raw, &[0]).unwrap();
        assert_eq!(out, "@@ -10,2 +10,3 @@ fn foo()\n ctx\n+A\n ctx2\n");
    }

    fn temp_repo_pl() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "gitstream_pl_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let run = |args: &[&str]| {
            ProcCommand::new("git")
                .current_dir(&dir)
                .args(args)
                .output()
                .unwrap();
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t.t"]);
        run(&["config", "user.name", "t"]);
        fs::write(dir.join("f.txt"), "l1\nl2\nl3\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "init"]);
        dir
    }

    fn staged_content(dir: &std::path::Path) -> String {
        let out = ProcCommand::new("git")
            .current_dir(dir)
            .args(["show", ":f.txt"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    #[test]
    fn build_partial_patch_none_when_empty() {
        let hunks = vec![LineHunkSelection {
            raw: "@@ -1,1 +1,2 @@\n l1\n+x\n".to_string(),
            selected: vec![],
        }];
        assert!(build_partial_patch("HEADER\n", &hunks).is_none());
    }

    #[test]
    fn build_partial_patch_prepends_header_and_skips_empty_hunks() {
        let hunks = vec![
            LineHunkSelection {
                raw: "@@ -1,1 +1,2 @@\n l1\n+x\n".to_string(),
                selected: vec![0],
            },
            LineHunkSelection {
                raw: "@@ -5,1 +6,2 @@\n l5\n+y\n".to_string(),
                selected: vec![],
            },
        ];
        let p = build_partial_patch("HDR\n", &hunks).unwrap();
        assert_eq!(p, "HDR\n@@ -1,1 +1,2 @@\n l1\n+x\n");
    }

    #[test]
    fn apply_lines_stages_only_selected_line() {
        let dir = temp_repo_pl();
        fs::write(dir.join("f.txt"), "l1\nl2\nNEW\nl3X\n").unwrap();
        let file_header =
            "diff --git a/f.txt b/f.txt\nindex 0000000..1111111 100644\n--- a/f.txt\n+++ b/f.txt\n";
        let raw = "@@ -1,3 +1,4 @@\n l1\n l2\n+NEW\n-l3\n+l3X\n";
        let hunks = vec![LineHunkSelection {
            raw: raw.to_string(),
            selected: vec![0],
        }];
        apply_lines(&dir, file_header, &hunks, LineOp::Stage).unwrap();
        assert_eq!(staged_content(&dir), "l1\nl2\nNEW\nl3\n");
        fs::remove_dir_all(&dir).ok();
    }
}

#[cfg(test)]
mod init_tests {
    use super::*;
    use std::fs;

    fn empty_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "gitstream_init_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn init_creates_git_dir() {
        let dir = empty_dir();
        init(&dir).unwrap();
        assert!(dir.join(".git").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clone_args_shape() {
        let args = clone_args("https://example.com/r.git", "/dest/r");
        assert_eq!(args, vec!["clone", "--", "https://example.com/r.git", "/dest/r"]);
    }

    #[test]
    fn remote_lifecycle() {
        let dir = empty_dir();
        init(&dir).unwrap();

        add_remote(&dir, "origin", "https://example.com/a.git").unwrap();
        let urls = super::super::query::remote_urls(&dir).unwrap();
        assert_eq!(urls.len(), 1);
        assert_eq!(urls[0].name, "origin");
        assert_eq!(urls[0].url, "https://example.com/a.git");

        set_remote_url(&dir, "origin", "https://example.com/b.git").unwrap();
        let urls = super::super::query::remote_urls(&dir).unwrap();
        assert_eq!(urls[0].url, "https://example.com/b.git");

        rename_remote(&dir, "origin", "upstream").unwrap();
        let names = super::super::query::remotes(&dir).unwrap();
        assert_eq!(names, vec!["upstream"]);

        remove_remote(&dir, "upstream").unwrap();
        assert!(super::super::query::remotes(&dir).unwrap().is_empty());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remote_name_rejects_flag() {
        let dir = empty_dir();
        init(&dir).unwrap();
        assert!(add_remote(&dir, "-x", "https://example.com/a.git").is_err());
        assert!(add_remote(&dir, "origin", "--upload-pack=evil").is_err());
        fs::remove_dir_all(&dir).ok();
    }
}
