//! Интеграция AppImage в меню и панель задач Linux.
//!
//! AppImage — просто исполняемый файл: в отличие от deb/rpm он не ставит
//! `.desktop`-ярлык и иконки. Без них панель (Cinnamon, GNOME, KDE) не может
//! сопоставить окно с приложением: показывает иконку-заглушку и не даёт
//! закрепить. Поэтому при запуске из AppImage сами пишем ярлык в
//! `~/.local/share/applications` и иконки в `~/.local/share/icons/hicolor`.
//!
//! Ярлык повторяет тот, что ставит deb/rpm-пакет: `GitStream.desktop` и
//! `StartupWMClass=gitstream` (instance-часть WM_CLASS `gitstream.Gitstream`,
//! её панели проверяют первой). Тогда значок, закреплённый ещё при deb-версии,
//! продолжает работать, а окно не появляется на панели вторым значком.
//! `Exec` указывает на текущий путь AppImage (`$APPIMAGE`), поэтому после
//! переноса файла или скачивания новой версии ярлык обновляется.

// Cinnamon 6.8 читает исходное окружение из /proc/<pid>/environ. Для
// AppImage он пропускает даже точное совпадение StartupWMClass и предлагает
// создать ярлык по имени бинарника внутри образа. Обычный unsetenv слишком
// поздний, поэтому один раз запускаем тот же бинарник без APPIMAGE и сразу
// возвращаем путь для Tauri, обновлений и запуска дочерних процессов.
#[cfg(target_os = "linux")]
pub fn prepare_cinnamon_launcher() {
    use std::env;
    use std::os::unix::process::CommandExt;

    const SAVED_PATH: &str = "GITSTREAM_CINNAMON_APPIMAGE";
    if !is_cinnamon() {
        return;
    }
    let (Some(dir), Ok(exe)) = (env::var_os("APPDIR"), env::current_exe()) else {
        return;
    };
    if dir.is_empty() || !exe.starts_with(&dir) {
        return;
    }
    if let Some(path) = env::var_os("APPIMAGE").filter(|p| !p.is_empty()) {
        let err = std::process::Command::new(exe)
            .args(env::args_os().skip(1))
            .env_remove("APPIMAGE")
            .env(SAVED_PATH, path)
            .exec();
        eprintln!("Cinnamon desktop integration failed: {err}");
    } else if let Some(path) = env::var_os(SAVED_PATH) {
        // main() вызывает нас до создания потоков.
        unsafe {
            env::set_var("APPIMAGE", path);
            env::remove_var(SAVED_PATH);
        }
    }
}

#[cfg(target_os = "linux")]
pub fn is_cinnamon() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|d| d.eq_ignore_ascii_case("X-Cinnamon") || d.eq_ignore_ascii_case("Cinnamon"))
}

#[cfg(target_os = "linux")]
pub fn integrate_appimage() {
    let Some(appimage) = std::env::var_os("APPIMAGE").filter(|p| !p.is_empty()) else {
        return;
    };
    let Some(data_home) = data_home() else {
        return;
    };
    // Ошибки не фатальны: приложение работает и без ярлыка.
    if let Err(err) = write_files(&data_home, std::path::Path::new(&appimage)) {
        eprintln!("AppImage desktop integration failed: {err}");
    }
}

#[cfg(not(target_os = "linux"))]
pub fn integrate_appimage() {}

/// Перенаправляет ярлык на новый файл AppImage (после автообновления).
#[cfg(target_os = "linux")]
pub fn point_to(appimage: &std::path::Path) {
    if let Some(data_home) = data_home() {
        if let Err(err) = write_files(&data_home, appimage) {
            eprintln!("AppImage desktop integration failed: {err}");
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub fn point_to(_appimage: &std::path::Path) {}

#[cfg(target_os = "linux")]
fn data_home() -> Option<std::path::PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|p| !p.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::Path::new(&h).join(".local/share")))
}

/// Имя ярлыка — как у deb/rpm-пакета (id приложения для панелей).
#[cfg(target_os = "linux")]
const DESKTOP_FILE: &str = "GitStream.desktop";
/// Ярлык, который писали версии 1.3.0–1.3.1; удаляется, иначе дубль в меню.
#[cfg(target_os = "linux")]
const LEGACY_DESKTOP_FILE: &str = "gitstream.desktop";
const MARKER: &str = "X-GitStream-AppImage=true";

#[cfg(target_os = "linux")]
const ICONS: &[(&str, &[u8])] = &[
    ("32x32", include_bytes!("../icons/32x32.png")),
    ("128x128", include_bytes!("../icons/128x128.png")),
    ("256x256", include_bytes!("../icons/256x256.png")),
    ("512x512", include_bytes!("../icons/512x512.png")),
];

#[cfg(target_os = "linux")]
fn write_files(data_home: &std::path::Path, appimage: &std::path::Path) -> std::io::Result<()> {
    let mut icons_changed = false;
    for (size, bytes) in ICONS {
        let path = data_home.join(format!("icons/hicolor/{size}/apps/gitstream.png"));
        icons_changed |= write_if_changed(&path, bytes)?;
    }

    let desktop = desktop_entry(appimage);
    let applications = data_home.join("applications");
    let mut entry_changed = write_if_changed(&applications.join(DESKTOP_FILE), desktop.as_bytes())?;
    let legacy = applications.join(LEGACY_DESKTOP_FILE);
    if std::fs::read_to_string(&legacy).is_ok_and(|text| text.contains(MARKER)) {
        entry_changed |= std::fs::remove_file(&legacy).is_ok();
    }

    // Best effort: устаревший icon-theme.cache или база ярлыков иначе могут
    // скрывать новые файлы до перелогина.
    if icons_changed {
        let _ = crate::shell_env::command("gtk-update-icon-cache")
            .args(["-f", "-t", "-q"])
            .arg(data_home.join("icons/hicolor"))
            .status();
    }
    if entry_changed {
        let _ = crate::shell_env::command("update-desktop-database")
            .arg("-q")
            .arg(&applications)
            .status();
    }
    Ok(())
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_entry(appimage: &std::path::Path) -> String {
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=GitStream\n\
         Comment=Desktop Git GUI for everyday workflows\n\
         Exec={} %U\n\
         TryExec={}\n\
         Icon=gitstream\n\
         Terminal=false\n\
         Categories=Development;RevisionControl;\n\
         StartupWMClass=gitstream\n\
         StartupNotify=true\n\
         {MARKER}\n",
        exec_quote(&appimage.to_string_lossy()),
        appimage.to_string_lossy(),
    )
}

/// Экранирование аргумента `Exec` по Desktop Entry Specification.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn exec_quote(path: &str) -> String {
    let mut out = String::from("\"");
    for ch in path.chars() {
        match ch {
            '"' | '`' | '$' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            '%' => out.push_str("%%"),
            _ => out.push(ch),
        }
    }
    out.push('"');
    // Внутри значения ключа `\` само экранируется (`\\`).
    out.replace('\\', "\\\\")
}

// При группировке окон Cinnamon берёт иконку из ярлыка и кэширует её по пути.
// Меняем только поле Icon собственного ярлыка AppImage, сохраняя путь обновления.
#[cfg(target_os = "linux")]
pub fn update_mail_icon(count: u32, png: Option<&[u8]>) -> bool {
    if !is_cinnamon() || std::env::var_os("APPIMAGE").is_none() {
        return false;
    }
    data_home().is_some_and(|home| set_mail_icon(&home, count, png).unwrap_or(false))
}

#[cfg(target_os = "linux")]
fn set_mail_icon(home: &std::path::Path, count: u32, png: Option<&[u8]>) -> std::io::Result<bool> {
    let path = home.join("applications").join(DESKTOP_FILE);
    let entry = std::fs::read_to_string(&path)?;
    if !entry.lines().any(|line| line == MARKER) {
        return Ok(false);
    }
    let Some(old) = entry.lines().find_map(|line| line.strip_prefix("Icon=")) else {
        return Ok(false);
    };
    let badge = |n: u32| home.join(format!("gitstream/unread-{n}.png"));
    let previous = std::path::Path::new(old)
        .file_stem()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_prefix("unread-"))
        .and_then(|n| n.parse().ok())
        .map(badge)
        .filter(|file| file == std::path::Path::new(old));
    if old != "gitstream" && previous.is_none() {
        return Ok(false);
    }
    let icon = match png {
        Some(bytes) if count > 0 => {
            let file = badge(count);
            write_if_changed(&file, bytes)?;
            file.to_string_lossy().into_owned()
        }
        _ => "gitstream".to_owned(),
    };
    if icon == old {
        return Ok(false);
    }
    let next = entry.replacen(&format!("\nIcon={old}\n"), &format!("\nIcon={icon}\n"), 1);
    let changed = write_if_changed(&path, next.as_bytes())?;
    if let Some(file) = previous.filter(|_| changed) {
        let _ = std::fs::remove_file(file);
    }
    Ok(changed)
}

#[cfg(target_os = "linux")]
fn write_if_changed(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).is_ok_and(|current| current == bytes) {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("tmp-gitstream");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exec_path_is_quoted_per_spec() {
        assert_eq!(
            exec_quote("/home/u/apps/GitStream.AppImage"),
            "\"/home/u/apps/GitStream.AppImage\""
        );
        assert_eq!(exec_quote("/a b/100%$x"), "\"/a b/100%%\\\\$x\"");
    }

    #[test]
    fn entry_matches_window_class_and_appimage_path() {
        let entry = desktop_entry(std::path::Path::new(
            "/home/u/appimage/GitStream_1.2.5_amd64.AppImage",
        ));
        assert!(entry.contains("Exec=\"/home/u/appimage/GitStream_1.2.5_amd64.AppImage\" %U\n"));
        assert!(entry.contains("StartupWMClass=gitstream\n"));
        assert!(entry.contains("Icon=gitstream\n"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn cinnamon_badge_tracks_the_count_and_leaves_other_launchers_untouched() {
        let dir = std::env::temp_dir().join(format!("gs-badge-{}", std::process::id()));
        let path = dir.join("applications/GitStream.desktop");
        let entry = desktop_entry(std::path::Path::new("/Example.AppImage"));
        write_if_changed(&path, entry.as_bytes()).unwrap();
        let icon = |n| dir.join(format!("gitstream/unread-{n}.png"));
        assert!(set_mail_icon(&dir, 3, Some(b"three")).unwrap());
        assert_eq!(std::fs::read(icon(3)).unwrap(), b"three");
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains(&format!("Icon={}", icon(3).display())));
        set_mail_icon(&dir, 1, Some(b"one")).unwrap();
        assert!(!icon(3).exists());
        set_mail_icon(&dir, 0, None).unwrap();
        assert!(!icon(1).exists());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), entry);
        std::fs::write(&path, "Icon=custom\n").unwrap();
        assert!(!set_mail_icon(&dir, 3, Some(b"three")).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Icon=custom\n");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn writes_entry_and_icons_and_updates_moved_path() {
        let dir = std::env::temp_dir().join(format!("gitstream-desktop-{}", std::process::id()));
        let legacy = dir.join("applications/gitstream.desktop");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, format!("[Desktop Entry]\n{MARKER}\n")).unwrap();
        write_files(&dir, std::path::Path::new("/old/GitStream.AppImage")).unwrap();
        write_files(&dir, std::path::Path::new("/new/GitStream.AppImage")).unwrap();
        assert!(!legacy.exists(), "legacy entry from 1.3.0 is removed");
        let entry = std::fs::read_to_string(dir.join("applications/GitStream.desktop")).unwrap();
        assert!(entry.contains("Exec=\"/new/GitStream.AppImage\" %U"));
        assert!(dir
            .join("icons/hicolor/512x512/apps/gitstream.png")
            .exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
