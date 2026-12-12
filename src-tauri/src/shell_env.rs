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
//!
//! Второе — окружение AppImage. Его AppRun выставляет `LD_LIBRARY_PATH`,
//! `PYTHONHOME`, `PERLLIB`, `PATH`, `GTK_*` и т.д. внутрь смонтированного образа.
//! Самому приложению (WebKitGTK) это нужно, а git, ssh, хукам (pre-commit на
//! Python, husky на node), браузеру — нет: они грузят чужие библиотеки и
//! модули и падают. Поэтому все внешние программы запускаются через
//! [`command`] / [`tokio_command`], которые вычищают из окружения ссылки на
//! образ.

use std::ffi::{OsStr, OsString};

/// Внешняя программа с окружением хоста (без следов AppImage).
pub fn command(program: impl AsRef<OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    for (key, value) in host_env_overrides() {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        };
    }
    cmd
}

/// Асинхронный вариант [`command`].
pub fn tokio_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    for (key, value) in host_env_overrides() {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        };
    }
    cmd
}

/// Переопределения окружения для дочерних процессов: `None` — удалить.
/// Вне AppImage — пусто. Считается на каждый запуск: дёшево, и PATH,
/// дополненный при старте, всегда актуален.
fn host_env_overrides() -> Vec<(OsString, Option<OsString>)> {
    let in_appimage = std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty());
    match std::env::var("APPDIR") {
        Ok(appdir) if in_appimage && appdir.len() > 1 => {
            appimage_overrides(&appdir, std::env::vars_os())
        }
        _ => Vec::new(),
    }
}

fn appimage_overrides(
    appdir: &str,
    vars: impl Iterator<Item = (OsString, OsString)>,
) -> Vec<(OsString, Option<OsString>)> {
    // Маркеры самого AppImage: другие AppImage, запущенные из хуков, иначе
    // примут наш APPDIR за свой.
    const MARKERS: [&str; 4] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];
    let appdir = appdir.trim_end_matches('/');
    let inside = |entry: &str| entry == appdir || entry.starts_with(&format!("{appdir}/"));
    let mut overrides = Vec::new();
    for (key, value) in vars {
        if key.to_str().is_some_and(|k| MARKERS.contains(&k)) {
            overrides.push((key, None));
            continue;
        }
        let Some(value) = value.to_str() else {
            continue;
        };
        if !value.contains(appdir) {
            continue;
        }
        let kept: Vec<&str> = value
            .split(':')
            .filter(|entry| !entry.is_empty() && !inside(entry))
            .collect();
        overrides.push((
            key,
            (!kept.is_empty()).then(|| OsString::from(kept.join(":"))),
        ));
    }
    overrides
}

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
    use std::process::Stdio;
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

    let mut cmd = command(&shell);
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
    fn appimage_entries_are_stripped_from_child_env() {
        let m = "/tmp/.mount_GitStrX";
        let vars = [
            (
                "LD_LIBRARY_PATH",
                format!("{m}/usr/lib/:{m}/usr/lib/x86_64-linux-gnu/"),
            ),
            ("PYTHONHOME", format!("{m}/usr/")),
            ("PATH", format!("/home/u/.nvm/bin:{m}/usr/bin/:/usr/bin")),
            (
                "XDG_DATA_DIRS",
                format!("{m}/usr/share:/usr/share:/usr/local/share"),
            ),
            ("GTK_DATA_PREFIX", m.to_string()),
            ("APPDIR", m.to_string()),
            ("APPIMAGE", "/home/u/GitStream.AppImage".to_string()),
            ("HOME", "/home/u".to_string()),
            ("OTHER", "/tmp/.mount_GitStrXY/lib".to_string()),
        ]
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
        let got: std::collections::HashMap<_, _> = appimage_overrides(m, vars.into_iter())
            .into_iter()
            .map(|(k, v)| {
                (
                    k.into_string().unwrap(),
                    v.map(|v| v.into_string().unwrap()),
                )
            })
            .collect();
        assert_eq!(got["LD_LIBRARY_PATH"], None);
        assert_eq!(got["PYTHONHOME"], None);
        assert_eq!(got["PATH"].as_deref(), Some("/home/u/.nvm/bin:/usr/bin"));
        assert_eq!(
            got["XDG_DATA_DIRS"].as_deref(),
            Some("/usr/share:/usr/local/share")
        );
        assert_eq!(got["GTK_DATA_PREFIX"], None);
        assert_eq!(got["APPDIR"], None);
        assert_eq!(got["APPIMAGE"], None);
        assert!(!got.contains_key("HOME"));
        // Похожий, но другой путь не трогаем.
        assert_eq!(got["OTHER"].as_deref(), Some("/tmp/.mount_GitStrXY/lib"));
    }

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
