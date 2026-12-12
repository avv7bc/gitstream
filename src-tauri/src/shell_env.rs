//! PATH пользовательской login-shell для дочерних git-процессов.
//!
//! Приложение, запущенное из меню/ярлыка (не из терминала), получает урезанный
//! PATH сессии: без `~/.nvm/.../bin`, `~/.volta/bin`, `~/.local/bin` и т.п.,
//! которые добавляются в `~/.bashrc`/`~/.zshrc`. Git-хуки (husky, lefthook →
//! commitlint и т.д.) запускают `node`/`npx` и падают с `env: node: No such
//! file or directory` (exit 127). Для merge-коммита это оставляет репозиторий
//! в состоянии `MERGE_HEAD` без конфликтов, а «Continue» (`git commit`) снова
//! падает на том же хуке.
//!
//! Решение — как у редакторов кода: один раз при старте спросить PATH у
//! интерактивной login-shell и подмешать его в PATH процесса, который
//! наследуют все дочерние git-команды.

#[cfg(unix)]
pub fn inherit_login_path() {
    use std::io::IsTerminal;

    // Из терминала PATH уже полный; к тому же interactive-shell с общим tty
    // может бороться за foreground-группу.
    if std::io::stdin().is_terminal() || std::io::stderr().is_terminal() {
        return;
    }
    let Some(shell_path) = login_shell_path() else {
        return;
    };
    let current = std::env::var("PATH").unwrap_or_default();
    let merged = merge_paths(&shell_path, &current);
    if merged != current {
        // Вызывается из main() до запуска Tauri и любых потоков.
        unsafe { std::env::set_var("PATH", merged) };
    }
}

#[cfg(not(unix))]
pub fn inherit_login_path() {}

/// Записи shell-PATH идут первыми (порядок как в терминале пользователя),
/// затем недостающие записи текущего PATH процесса.
#[cfg_attr(not(unix), allow(dead_code))]
fn merge_paths(shell: &str, current: &str) -> String {
    let mut seen = std::collections::HashSet::new();
    shell
        .split(':')
        .chain(current.split(':'))
        .filter(|entry| !entry.is_empty() && seen.insert(*entry))
        .collect::<Vec<_>>()
        .join(":")
}

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    const MARK: &str = "__GITSTREAM_PATH__";
    const TIMEOUT: Duration = Duration::from_secs(3);

    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| s.starts_with('/'))
        .unwrap_or_else(|| "/bin/sh".into());
    // PATH печатает /bin/sh, а не сама shell: у fish `$PATH` — список, а не
    // строка через ':'. Маркеры отсекают вывод rc-файлов (приветствия и т.п.).
    let script = format!("printf {MARK}; /bin/sh -c 'printf %s \"$PATH\"'; printf {MARK}");

    let mut cmd = Command::new(&shell);
    cmd.args(["-i", "-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Новая сессия без управляющего терминала: interactive-shell не тронет tty
    // и не остановится по SIGTTIN/SIGTTOU.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().ok()?;

    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        out
    });

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < TIMEOUT => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                // Зависший rc-файл (ждёт ввода и т.п.) — убиваем всю группу.
                unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = String::from_utf8(reader.join().ok()?).ok()?;
    extract_marked(&out, MARK)
}

#[cfg_attr(not(unix), allow(dead_code))]
fn extract_marked(out: &str, mark: &str) -> Option<String> {
    let start = out.find(mark)? + mark.len();
    let len = out[start..].find(mark)?;
    let path = out[start..start + len].trim();
    (!path.is_empty()).then(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_entries_come_first_without_duplicates() {
        assert_eq!(
            merge_paths("/home/u/.nvm/bin:/usr/bin", "/usr/bin:/bin:"),
            "/home/u/.nvm/bin:/usr/bin:/bin"
        );
    }

    #[test]
    fn extracts_path_between_markers_ignoring_rc_noise() {
        let out = "Welcome!\nM/a:/bMtrailing";
        assert_eq!(extract_marked(out, "M").as_deref(), Some("/a:/b"));
        assert_eq!(extract_marked("no markers", "M"), None);
        assert_eq!(extract_marked("MM", "M"), None);
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_reports_a_path() {
        let path = login_shell_path().expect("login shell PATH");
        assert!(
            path.split(':').any(|p| p == "/usr/bin" || p == "/bin"),
            "{path}"
        );
    }
}
