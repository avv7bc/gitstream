use base64::Engine;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::DialogExt;

use serde::{Deserialize, Serialize};

const DEFAULT_NETWORK_TIMEOUT_SECS: u64 = 10;
const DEFAULT_WORKBENCH_FONT_FAMILY: &str = "Ubuntu";
const DEFAULT_WORKBENCH_FONT_SIZE: u8 = 15;
const DEFAULT_EDITOR_FONT_FAMILY: &str = "Ubuntu Mono";
const DEFAULT_EDITOR_FONT_SIZE: u8 = 13;
const DEFAULT_LANGUAGE: &str = "en";

fn default_network_timeout_secs() -> u64 {
    DEFAULT_NETWORK_TIMEOUT_SECS
}
fn default_workbench_font_family() -> String {
    DEFAULT_WORKBENCH_FONT_FAMILY.to_string()
}
fn default_workbench_font_size() -> u8 {
    DEFAULT_WORKBENCH_FONT_SIZE
}
fn default_editor_font_family() -> String {
    DEFAULT_EDITOR_FONT_FAMILY.to_string()
}
fn default_editor_font_size() -> u8 {
    DEFAULT_EDITOR_FONT_SIZE
}
fn default_close_to_tray() -> bool {
    true
}
fn default_language() -> String {
    DEFAULT_LANGUAGE.to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AppSettings {
    #[serde(default = "default_network_timeout_secs")]
    pub network_timeout_secs: u64,
    #[serde(default)]
    pub background_fetch_minutes: u64,
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    #[serde(default = "default_workbench_font_family")]
    pub workbench_font_family: String,
    #[serde(default = "default_workbench_font_size")]
    pub workbench_font_size: u8,
    #[serde(default = "default_editor_font_family")]
    pub editor_font_family: String,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: u8,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub files_tree_view: bool,
    #[serde(default)]
    pub files_show_all: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        AppSettings {
            network_timeout_secs: DEFAULT_NETWORK_TIMEOUT_SECS,
            background_fetch_minutes: 0,
            close_to_tray: default_close_to_tray(),
            workbench_font_family: DEFAULT_WORKBENCH_FONT_FAMILY.to_string(),
            workbench_font_size: DEFAULT_WORKBENCH_FONT_SIZE,
            editor_font_family: DEFAULT_EDITOR_FONT_FAMILY.to_string(),
            editor_font_size: DEFAULT_EDITOR_FONT_SIZE,
            language: DEFAULT_LANGUAGE.to_string(),
            files_tree_view: false,
            files_show_all: false,
        }
    }
}

/// Чтение настроек из конкретного файла. Отсутствие файла или битый JSON →
/// дефолты + перезапись валидным дефолтом.
fn read_settings_at(path: &Path) -> AppSettings {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<AppSettings>(&raw) {
            Ok(s) => s,
            Err(_) => {
                let def = AppSettings::default();
                let _ = write_settings_at(path, &def);
                def
            }
        },
        Err(_) => {
            let def = AppSettings::default();
            let _ = write_settings_at(path, &def);
            def
        }
    }
}

fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("Invalid path")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(data)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn write_settings_at(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let data = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic(path, &data)
}

const MAX_ARCHIVE: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
pub struct Archive {
    name: String,
    contents: String,
}

#[tauri::command]
pub async fn open_settings_archive(app: tauri::AppHandle) -> Result<Option<Archive>, String> {
    tokio::task::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("GitStream", &["gitstream"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;
        let file = fs::File::open(&path).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(MAX_ARCHIVE as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > MAX_ARCHIVE || !bytes.starts_with(b"GitStream") {
            return Err("Invalid archive".into());
        }
        Ok(Some(Archive {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            contents: base64::engine::general_purpose::STANDARD.encode(bytes),
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_settings_archive(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("Invalid archive".into());
    };
    if !data.starts_with(b"GitStream\x01") || data.len() > MAX_ARCHIVE {
        return Err("Invalid archive".into());
    }
    let bytes = data.clone();
    tokio::task::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("GitStream", &["gitstream"])
            .set_file_name("settings.gitstream")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let mut path = file.into_path().map_err(|e| e.to_string())?;
        if path.extension().is_none_or(|ext| ext != "gitstream") {
            path.as_mut_os_string().push(".gitstream");
            if path.exists() {
                return Err("File exists".into());
            }
        }
        write_atomic(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
pub fn get_settings(app: tauri::AppHandle) -> Result<AppSettings, String> {
    let path = settings_path(&app)?;
    Ok(read_settings_at(&path))
}

#[tauri::command]
pub fn set_settings(app: tauri::AppHandle, settings: AppSettings) -> Result<(), String> {
    let path = settings_path(&app)?;
    write_settings_at(&path, &settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path() -> PathBuf {
        std::env::temp_dir().join(format!(
            "gitstream_settings_test_{}_{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn missing_file_returns_defaults_and_creates_file() {
        let p = temp_path();
        assert!(!p.exists());
        let s = read_settings_at(&p);
        assert_eq!(s, AppSettings::default());
        assert_eq!(s.network_timeout_secs, 10);
        assert_eq!(s.background_fetch_minutes, 0);
        assert!(p.exists(), "file should be created with defaults");
        fs::remove_file(&p).ok();
    }

    #[test]
    fn round_trip_write_then_read() {
        let p = temp_path();
        let s = AppSettings {
            network_timeout_secs: 42,
            background_fetch_minutes: 5,
            close_to_tray: false,
            workbench_font_family: DEFAULT_WORKBENCH_FONT_FAMILY.to_string(),
            workbench_font_size: DEFAULT_WORKBENCH_FONT_SIZE,
            editor_font_family: DEFAULT_EDITOR_FONT_FAMILY.to_string(),
            editor_font_size: DEFAULT_EDITOR_FONT_SIZE,
            language: DEFAULT_LANGUAGE.to_string(),
            files_tree_view: false,
            files_show_all: false,
        };
        write_settings_at(&p, &s).unwrap();
        let back = read_settings_at(&p);
        assert_eq!(back, s);
        fs::remove_file(&p).ok();
    }

    #[test]
    fn corrupt_json_returns_defaults_and_rewrites() {
        let p = temp_path();
        fs::write(&p, "{ not json").unwrap();
        let s = read_settings_at(&p);
        assert_eq!(s, AppSettings::default());
        let raw = fs::read_to_string(&p).unwrap();
        let parsed: AppSettings = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed, AppSettings::default());
        fs::remove_file(&p).ok();
    }

    #[test]
    fn close_to_tray_defaults_on_and_respects_opt_out() {
        let old: AppSettings = serde_json::from_str(r#"{"language":"ru"}"#).unwrap();
        let off: AppSettings = serde_json::from_str(r#"{"close_to_tray":false}"#).unwrap();
        for (settings, expected) in [(AppSettings::default(), true), (old, true), (off, false)] {
            assert_eq!(
                serde_json::to_value(settings).unwrap()["close_to_tray"],
                expected
            );
        }
    }

    #[test]
    fn font_fields_default_correctly() {
        let s = AppSettings::default();
        assert_eq!(s.workbench_font_family, "Ubuntu");
        assert_eq!(s.workbench_font_size, 15);
        assert_eq!(s.editor_font_family, "Ubuntu Mono");
        assert_eq!(s.editor_font_size, 13);
    }

    #[test]
    fn old_settings_json_without_font_fields_uses_defaults() {
        let p = temp_path();
        // JSON без новых полей — как у существующих пользователей
        fs::write(&p, r#"{"network_timeout_secs":30}"#).unwrap();
        let s = read_settings_at(&p);
        assert_eq!(s.network_timeout_secs, 30);
        assert_eq!(s.workbench_font_size, 15);
        assert_eq!(s.editor_font_size, 13);
        fs::remove_file(&p).ok();
    }

    #[test]
    fn font_fields_round_trip() {
        let p = temp_path();
        let s = AppSettings {
            network_timeout_secs: 10,
            background_fetch_minutes: 0,
            close_to_tray: default_close_to_tray(),
            workbench_font_family: "Segoe UI, sans-serif".to_string(),
            workbench_font_size: 14,
            editor_font_family: "Fira Code, monospace".to_string(),
            editor_font_size: 16,
            language: DEFAULT_LANGUAGE.to_string(),
            files_tree_view: false,
            files_show_all: false,
        };
        write_settings_at(&p, &s).unwrap();
        let back = read_settings_at(&p);
        assert_eq!(back, s);
        fs::remove_file(&p).ok();
    }
}
