//! Интеграция AppImage в меню и панель задач Linux.
//!
//! AppImage — просто исполняемый файл: в отличие от deb/rpm он не ставит
//! `.desktop`-ярлык и иконки. Без них панель (Cinnamon, GNOME, KDE) не может
//! сопоставить окно с приложением: показывает иконку-заглушку и не даёт
//! закрепить. Поэтому при запуске из AppImage сами пишем ярлык в
//! `~/.local/share/applications` и иконки в `~/.local/share/icons/hicolor`.
//!
//! Имя ярлыка и `StartupWMClass` совпадают с классом окна (`gitstream.Gitstream`
//! в WM_CLASS — его выставляет GTK из имени бинаря). `Exec` указывает на
//! текущий путь AppImage (`$APPIMAGE`), поэтому после переноса файла или
//! скачивания новой версии ярлык обновляется при следующем запуске.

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
    let entry_changed =
        write_if_changed(&applications.join("gitstream.desktop"), desktop.as_bytes())?;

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
         StartupWMClass=Gitstream\n\
         StartupNotify=true\n\
         X-GitStream-AppImage=true\n",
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
        assert!(entry.contains("StartupWMClass=Gitstream\n"));
        assert!(entry.contains("Icon=gitstream\n"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn writes_entry_and_icons_and_updates_moved_path() {
        let dir = std::env::temp_dir().join(format!("gitstream-desktop-{}", std::process::id()));
        write_files(&dir, std::path::Path::new("/old/GitStream.AppImage")).unwrap();
        write_files(&dir, std::path::Path::new("/new/GitStream.AppImage")).unwrap();
        let entry = std::fs::read_to_string(dir.join("applications/gitstream.desktop")).unwrap();
        assert!(entry.contains("Exec=\"/new/GitStream.AppImage\" %U"));
        assert!(dir
            .join("icons/hicolor/512x512/apps/gitstream.png")
            .exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
