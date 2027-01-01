//! Автообновление GitStream из GitHub Releases.
//!
//! Схема зависит от того, как установлено приложение:
//! - **AppImage** — загружается рядом с текущим файлом. Только по кнопке
//!   установки проверенный образ заменяет старый и обновляется ярлык.
//! - **deb / rpm** — загружаются в `~/.cache/gitstream/updates`,
//!   установка через `pkexec` (системное окно ввода пароля).
//! - Прочее (Windows, macOS, сборка из исходников) — только уведомление со
//!   ссылкой на релиз.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/avv7bc/gitstream/releases/latest";
const USER_AGENT: &str = "gitstream-app";

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum InstallKind {
    AppImage,
    Deb,
    Rpm,
    Manual,
}

#[derive(Clone, Debug, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub release_url: String,
    pub install_kind: InstallKind,
    /// Релиз уже опубликован, но файла под этот способ установки в нём ещё нет
    /// (сборка платформы не закончилась). Уведомлять рано — проверить позже.
    pub assets_pending: bool,
}

/// Ход загрузки для уведомления (событие `update_progress`), в байтах.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct DownloadProgress {
    pub done: u64,
    pub total: u64,
}

/// Чаще сообщать о ходе загрузки незачем: глаз не заметит, а IPC нагрузит.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

/// Пропускает первое и последнее сообщение, промежуточные — не чаще
/// `PROGRESS_INTERVAL`.
#[derive(Default)]
struct ProgressThrottle {
    last: Option<Instant>,
}

impl ProgressThrottle {
    fn allow(&mut self, now: Instant, progress: DownloadProgress) -> bool {
        let due = self
            .last
            .is_none_or(|last| now.duration_since(last) >= PROGRESS_INTERVAL);
        if due || progress.done >= progress.total {
            self.last = Some(now);
            return true;
        }
        false
    }
}

#[derive(Clone, Debug)]
struct Asset {
    name: String,
    url: String,
    size: u64,
    sha256: Option<String>,
}

#[derive(Clone, Debug)]
struct Release {
    version: String,
    asset: Option<Asset>,
}

#[derive(Clone, Debug)]
struct Ready {
    version: String,
    kind: InstallKind,
    asset: Asset,
    path: PathBuf,
    installed: bool,
}

static LATEST: Mutex<Option<Release>> = Mutex::new(None);
static READY: Mutex<Option<Ready>> = Mutex::new(None);
static BUSY: AtomicBool = AtomicBool::new(false);

/// Способ установки определяется один раз, до любых подмен файлов.
static INSTALL: LazyLock<(InstallKind, Option<PathBuf>)> = LazyLock::new(detect_install);

/// Путь к исполняемому файлу; после замены пакетом Linux дописывает
/// « (deleted)» к ссылке /proc/self/exe.
fn current_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let text = exe.to_string_lossy();
    Some(match text.strip_suffix(" (deleted)") {
        Some(stripped) => PathBuf::from(stripped),
        None => exe,
    })
}

fn detect_install() -> (InstallKind, Option<PathBuf>) {
    if !cfg!(target_os = "linux") || std::env::consts::ARCH != "x86_64" {
        return (InstallKind::Manual, None);
    }
    if let Some(appimage) = std::env::var_os("APPIMAGE").filter(|p| !p.is_empty()) {
        return (InstallKind::AppImage, Some(PathBuf::from(appimage)));
    }
    let Some(exe) = current_exe() else {
        return (InstallKind::Manual, None);
    };
    if !exe.starts_with("/usr") {
        return (InstallKind::Manual, None);
    }
    let owned_by = |program: &str, args: &[&str]| {
        has_program(program)
            && crate::shell_env::command(program)
                .args(args)
                .arg(&exe)
                .output()
                .is_ok_and(|out| out.status.success())
    };
    if owned_by("dpkg-query", &["-S"]) {
        (InstallKind::Deb, Some(exe))
    } else if owned_by("rpm", &["-qf"]) {
        (InstallKind::Rpm, Some(exe))
    } else {
        (InstallKind::Manual, None)
    }
}

fn has_program(name: &str) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|dir| is_executable(&dir.join(name))))
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

/// Файл релиза под текущий способ установки.
fn asset_suffix(kind: InstallKind) -> Option<&'static str> {
    match kind {
        InstallKind::AppImage => Some("_amd64.AppImage"),
        InstallKind::Deb => Some("_amd64.deb"),
        InstallKind::Rpm => Some(".x86_64.rpm"),
        InstallKind::Manual => None,
    }
}

fn pick_asset(json: &serde_json::Value, kind: InstallKind) -> Option<Asset> {
    let suffix = asset_suffix(kind)?;
    json["assets"].as_array()?.iter().find_map(|asset| {
        let name = asset["name"].as_str()?;
        if !name.ends_with(suffix) || name.contains('/') || name.starts_with('.') {
            return None;
        }
        Some(Asset {
            name: name.to_string(),
            url: asset["browser_download_url"]
                .as_str()
                .filter(|url| url.starts_with("https://github.com/"))?
                .to_string(),
            size: asset["size"].as_u64()?,
            sha256: asset["digest"]
                .as_str()
                .and_then(|d| d.strip_prefix("sha256:"))
                .map(str::to_ascii_lowercase),
        })
    })
}

fn client(timeout: Option<Duration>) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15));
    builder = match timeout {
        Some(timeout) => builder.timeout(timeout),
        // Загрузка большого файла: без общего лимита, но без зависаний.
        None => builder.read_timeout(Duration::from_secs(60)),
    };
    builder.build().map_err(|e| e.to_string())
}

pub async fn check(current: &str) -> Result<Option<UpdateInfo>, String> {
    let _busy = BusyGuard::acquire()?;
    let json = client(Some(Duration::from_secs(10)))?
        .get(LATEST_RELEASE_API)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|e| e.without_url().to_string())?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let result = parse_release(&json, current, INSTALL.0)?;
    *lock(&LATEST) = result.as_ref().map(|(_, release)| release.clone());
    Ok(result.map(|(info, _)| info))
}

fn parse_release(
    json: &serde_json::Value,
    current: &str,
    detected: InstallKind,
) -> Result<Option<(UpdateInfo, Release)>, String> {
    let tag = json["tag_name"].as_str().ok_or("Missing release tag")?;
    let version = tag.strip_prefix('v').unwrap_or(tag);
    if version.split('.').count() != 3 || !version.split('.').all(|n| n.parse::<u32>().is_ok()) {
        return Err("Invalid release version".into());
    }
    let release_url = json["html_url"]
        .as_str()
        .filter(|url| url.starts_with("https://github.com/avv7bc/gitstream/releases/"))
        .ok_or("Invalid release URL")?;
    if !crate::commands::version_gt(tag, current) {
        return Ok(None);
    }

    let asset = pick_asset(json, detected);
    let (install_kind, assets_pending) = classify(detected, asset.is_some());
    let info = UpdateInfo {
        version: version.to_string(),
        release_url: release_url.to_string(),
        install_kind,
        assets_pending,
    };
    let release = Release {
        version: version.to_string(),
        asset,
    };
    Ok(Some((info, release)))
}

/// Способ обновления по найденному файлу релиза. Нет файла для автоустановки
/// (AppImage/deb/rpm) — значит, сборка ещё выкладывается: `assets_pending`.
fn classify(detected: InstallKind, has_asset: bool) -> (InstallKind, bool) {
    match (detected, has_asset) {
        (InstallKind::Manual, _) => (InstallKind::Manual, false),
        (kind, true) => (kind, false),
        (_, false) => (InstallKind::Manual, true),
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

struct BusyGuard;

impl BusyGuard {
    fn acquire() -> Result<Self, String> {
        if BUSY.swap(true, Ordering::SeqCst) {
            return Err("Another update step is already running.".into());
        }
        Ok(BusyGuard)
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

fn cache_dir() -> Option<PathBuf> {
    std::env::var_os("XDG_CACHE_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".cache")))
        .map(|dir| dir.join("gitstream/updates"))
}

/// Скачивает обновление, найденное последней проверкой. `on_progress` получает
/// ход загрузки; если пакет уже лежит в кэше, не вызывается.
pub async fn download(on_progress: impl Fn(DownloadProgress)) -> Result<(), String> {
    let _busy = BusyGuard::acquire()?;
    let release = lock(&LATEST).clone().ok_or("Check for updates first.")?;
    if lock(&READY)
        .as_ref()
        .is_some_and(|ready| ready.version == release.version)
    {
        return Ok(());
    }
    let asset = release
        .asset
        .clone()
        .ok_or("No installable file for this system in the release.")?;
    let kind = INSTALL.0;

    let target = match kind {
        InstallKind::AppImage => {
            // В том же каталоге, чтобы при установке хватило атомарного rename.
            let current = INSTALL.1.as_ref().ok_or("AppImage path is unknown.")?;
            let name = current
                .file_name()
                .ok_or("AppImage file name is unknown.")?;
            current.with_file_name(format!(".{}.ready", name.to_string_lossy()))
        }
        InstallKind::Deb | InstallKind::Rpm => {
            let dir = cache_dir().ok_or("Cache folder is unknown.")?;
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    if entry.file_name() != asset.name.as_str() {
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
            dir.join(&asset.name)
        }
        InstallKind::Manual => return Err("Automatic update is not supported here.".into()),
    };

    if asset.sha256.is_none() {
        return Err("Missing SHA-256 digest".into());
    }
    if !matches_asset(&target, &asset) {
        let part = target.with_file_name(format!(".{}.part", asset.name));
        // После аварийного выхода может остаться незавершённая загрузка.
        let _ = std::fs::remove_file(&part);
        fetch(&asset, &part, &on_progress).await?;
        std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
    }
    *lock(&READY) = Some(Ready {
        version: release.version,
        kind,
        asset,
        path: target,
        installed: false,
    });
    Ok(())
}

/// Уже скачанный ранее файл совпадает с релизом (размер + хеш).
fn matches_asset(path: &Path, asset: &Asset) -> bool {
    if !path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == asset.size)
    {
        return false;
    }
    let (Ok(mut file), Some(expected)) = (std::fs::File::open(path), &asset.sha256) else {
        return false;
    };
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).is_ok_and(|size| size == asset.size)
        && hex(&hasher.finalize()) == *expected
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Потоковая загрузка с проверкой размера и SHA-256. При ошибке `.part`
/// удаляется.
async fn fetch(
    asset: &Asset,
    part: &Path,
    on_progress: &impl Fn(DownloadProgress),
) -> Result<(), String> {
    use std::io::Write;

    let mut file = std::fs::File::create_new(part)
        .map_err(|e| format!("Could not write {}: {e}", part.display()))?;
    let result = async {
        let mut resp = client(None)?
            .get(&asset.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("Download failed: {e}"))?;
        let mut hasher = Sha256::new();
        let mut written: u64 = 0;
        let mut throttle = ProgressThrottle::default();
        let mut report = |done: u64| {
            let progress = DownloadProgress {
                done,
                total: asset.size,
            };
            if throttle.allow(Instant::now(), progress) {
                on_progress(progress);
            }
        };
        report(0);
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Download failed: {e}"))?
        {
            written += chunk.len() as u64;
            if written > asset.size {
                return Err("Downloaded file is larger than expected.".to_string());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            report(written);
        }
        file.sync_all().map_err(|e| e.to_string())?;
        if written != asset.size {
            return Err(format!(
                "Download incomplete: {written} of {} bytes.",
                asset.size
            ));
        }
        if let Some(expected) = &asset.sha256 {
            if &hex(&hasher.finalize()) != expected {
                return Err("Checksum mismatch: the downloaded file is corrupted.".into());
            }
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_file(part);
    }
    result
}

/// Ставит скачанный AppImage на место текущего. Возвращает путь новой версии.
///
/// Файл с версией в имени (`GitStream_1.2.4_amd64.AppImage`) получает имя
/// нового релиза, старый удаляется; иначе (`GitStream.AppImage`) файл
/// подменяется под тем же именем. Работающая копия не страдает: смонтированный
/// образ держит свой inode до выхода.
fn install_appimage(part: &Path, current: &Path, named: &Path) -> Result<PathBuf, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(part, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    let versioned = current
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(is_versioned_appimage_name);
    let target = if versioned {
        named.to_path_buf()
    } else {
        current.to_path_buf()
    };
    std::fs::rename(part, &target)
        .map_err(|e| format!("Could not place {}: {e}", target.display()))?;
    if target != current {
        let _ = std::fs::remove_file(current);
    }
    Ok(target)
}

fn is_versioned_appimage_name(name: &str) -> bool {
    name.strip_prefix("GitStream_")
        .and_then(|rest| rest.strip_suffix("_amd64.AppImage"))
        .is_some_and(|version| {
            !version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.')
        })
}

/// Между загрузкой и нажатием кнопки файл мог измениться.
pub async fn install() -> Result<(), String> {
    let _busy = BusyGuard::acquire()?;
    let ready = lock(&READY).clone().ok_or("Nothing to install.")?;
    if ready.installed {
        return Ok(());
    }
    if !matches_asset(&ready.path, &ready.asset) {
        *lock(&READY) = None;
        return Err("invalid_download".into());
    }
    if ready.kind == InstallKind::AppImage {
        let current = INSTALL.1.as_ref().ok_or("AppImage path is unknown.")?;
        let target = install_appimage(
            &ready.path,
            current,
            &current.with_file_name(&ready.asset.name),
        )?;
        if target != *current {
            crate::desktop_entry::point_to(&target);
        }
        *lock(&READY) = Some(Ready {
            installed: true,
            path: target,
            ..ready
        });
        return Ok(());
    }
    if !has_program("pkexec") {
        return Err(format!(
            "pkexec is not available. Install the package manually: {}",
            ready.path.display()
        ));
    }
    let package = ready.path.to_string_lossy().to_string();
    let mut args: Vec<String> = match ready.kind {
        InstallKind::Deb if has_program("apt-get") => vec![
            "env".into(),
            "DEBIAN_FRONTEND=noninteractive".into(),
            "apt-get".into(),
            "install".into(),
            "-y".into(),
        ],
        InstallKind::Deb => vec!["dpkg".into(), "-i".into()],
        InstallKind::Rpm if has_program("dnf") => {
            vec!["dnf".into(), "install".into(), "-y".into()]
        }
        InstallKind::Rpm if has_program("zypper") => vec![
            "zypper".into(),
            "--non-interactive".into(),
            "install".into(),
            "--allow-unsigned-rpm".into(),
        ],
        InstallKind::Rpm => vec!["rpm".into(), "-U".into()],
        _ => return Err("Nothing to install.".into()),
    };
    args.push(package);

    let output = crate::shell_env::tokio_command("pkexec")
        .args(&args)
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|e| format!("Could not start pkexec: {e}"))?;
    crate::app_log::log_git(
        &["(update)", "pkexec", &args.join(" ")],
        &String::from_utf8_lossy(&output.stderr),
        output.status.success(),
    );
    match output.status.code() {
        Some(0) => {}
        // 126 — окно пароля закрыто, 127 — не авторизован.
        Some(126) | Some(127) => return Err("cancelled".into()),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let tail: Vec<&str> = stderr.lines().rev().take(6).collect();
            return Err(format!(
                "Installation failed: {}",
                tail.into_iter().rev().collect::<Vec<_>>().join("\n")
            ));
        }
    }
    let _ = std::fs::remove_file(&ready.path);
    if let Some(slot) = lock(&READY).as_mut() {
        slot.installed = true;
    }
    Ok(())
}

/// Запускает установленную новую версию отдельным процессом. Выход из
/// текущего — на стороне вызывающего (`app.exit`).
pub fn spawn_new_version(app: &tauri::AppHandle) -> Result<(), String> {
    let ready = lock(&READY).clone().ok_or("No update is ready.")?;
    if !ready.installed {
        return Err("The update is not installed yet.".into());
    }
    let target = match ready.kind {
        InstallKind::AppImage => ready.path,
        _ => INSTALL
            .1
            .clone()
            .or_else(current_exe)
            .ok_or("Executable path is unknown.")?,
    };
    let mut cmd = crate::shell_env::command(&target);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    unsafe {
        use std::os::unix::process::CommandExt;
        // Своя сессия: новая версия не завершится вместе с нами.
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    if !target.is_file() {
        return Err(format!("Executable not found: {}", target.display()));
    }
    // Новый процесс стартует до app.exit(). Освобождаем имя на D-Bus,
    // иначе он может только показать старое окно и тут же завершиться.
    tauri_plugin_single_instance::destroy(app);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not start {}: {e}", target.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release_json() -> serde_json::Value {
        serde_json::json!({
            "assets": [
                {"name": "GitStream_1.3.0_amd64.deb", "size": 10,
                 "digest": "sha256:ABCDEF",
                 "browser_download_url": "https://github.com/avv7bc/gitstream/releases/download/v1.3.0/GitStream_1.3.0_amd64.deb"},
                {"name": "GitStream_1.3.0_amd64.AppImage", "size": 20,
                 "browser_download_url": "https://github.com/avv7bc/gitstream/releases/download/v1.3.0/GitStream_1.3.0_amd64.AppImage"},
                {"name": "GitStream-1.3.0-1.x86_64.rpm", "size": 30,
                 "browser_download_url": "https://evil.example/GitStream-1.3.0-1.x86_64.rpm"}
            ]
        })
    }

    #[test]
    fn distinguishes_current_pending_and_invalid_releases() {
        let mut json = release_json();
        assert!(parse_release(&json, "1.3.0", InstallKind::AppImage).is_err());
        json["tag_name"] = "v1.3.0".into();
        json["html_url"] = "https://github.com/avv7bc/gitstream/releases/tag/v1.3.0".into();
        assert!(parse_release(&json, "1.3.0", InstallKind::AppImage)
            .unwrap()
            .is_none());
        let (info, _) = parse_release(&json, "1.2.0", InstallKind::Rpm)
            .unwrap()
            .unwrap();
        assert!(info.assets_pending);
        json["tag_name"] = "invalid".into();
        assert!(parse_release(&json, "1.3.0", InstallKind::AppImage).is_err());
    }

    #[test]
    fn picks_asset_for_install_kind() {
        let json = release_json();
        let deb = pick_asset(&json, InstallKind::Deb).unwrap();
        assert_eq!(deb.name, "GitStream_1.3.0_amd64.deb");
        assert_eq!(deb.sha256.as_deref(), Some("abcdef"));
        let appimage = pick_asset(&json, InstallKind::AppImage).unwrap();
        assert_eq!(appimage.size, 20);
        assert_eq!(appimage.sha256, None);
        // Ссылки не на github.com не принимаются.
        assert!(pick_asset(&json, InstallKind::Rpm).is_none());
        assert!(pick_asset(&json, InstallKind::Manual).is_none());
    }

    #[test]
    fn missing_asset_for_auto_install_is_pending_not_manual() {
        assert_eq!(
            classify(InstallKind::AppImage, true),
            (InstallKind::AppImage, false)
        );
        assert_eq!(
            classify(InstallKind::AppImage, false),
            (InstallKind::Manual, true)
        );
        assert_eq!(
            classify(InstallKind::Deb, false),
            (InstallKind::Manual, true)
        );
        assert_eq!(
            classify(InstallKind::Manual, false),
            (InstallKind::Manual, false)
        );
        assert_eq!(
            classify(InstallKind::Manual, true),
            (InstallKind::Manual, false)
        );
    }

    #[test]
    fn progress_is_throttled_but_first_and_last_always_pass() {
        let mut throttle = ProgressThrottle::default();
        let start = Instant::now();
        let at = |done| DownloadProgress { done, total: 100 };
        assert!(throttle.allow(start, at(0)));
        assert!(!throttle.allow(start + Duration::from_millis(50), at(10)));
        assert!(throttle.allow(start + Duration::from_millis(200), at(40)));
        assert!(!throttle.allow(start + Duration::from_millis(300), at(60)));
        assert!(throttle.allow(start + Duration::from_millis(310), at(100)));
    }

    #[test]
    fn recognises_versioned_appimage_names() {
        assert!(is_versioned_appimage_name("GitStream_1.2.4_amd64.AppImage"));
        assert!(!is_versioned_appimage_name("GitStream.AppImage"));
        assert!(!is_versioned_appimage_name(
            "GitStream_latest_amd64.AppImage"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn appimage_replacement_renames_versioned_file_and_keeps_plain_name() {
        let dir = std::env::temp_dir().join(format!("gitstream-upd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let old = dir.join("GitStream_1.2.4_amd64.AppImage");
        std::fs::write(&old, "old").unwrap();
        let part = dir.join(".new.part");
        std::fs::write(&part, "new").unwrap();
        let named = dir.join("GitStream_1.3.0_amd64.AppImage");
        assert_eq!(install_appimage(&part, &old, &named).unwrap(), named);
        assert!(!old.exists());
        assert_eq!(std::fs::read_to_string(&named).unwrap(), "new");

        let plain = dir.join("GitStream.AppImage");
        std::fs::write(&plain, "old").unwrap();
        std::fs::write(&part, "newer").unwrap();
        assert_eq!(install_appimage(&part, &plain, &named).unwrap(), plain);
        assert_eq!(std::fs::read_to_string(&plain).unwrap(), "newer");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cached_package_is_reused_only_when_hash_matches() {
        let dir = std::env::temp_dir().join(format!("gitstream-upd-hash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pkg.deb");
        std::fs::write(&path, b"abc").unwrap();
        let mut asset = Asset {
            name: "pkg.deb".into(),
            url: String::new(),
            size: 3,
            sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into()),
        };
        assert!(matches_asset(&path, &asset));
        asset.sha256 = Some("00".into());
        assert!(!matches_asset(&path, &asset));
        asset.sha256 = None;
        assert!(!matches_asset(&path, &asset));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Ручная проверка на живом GitHub-релизе (качает ~80 МБ):
/// `cargo test live_appimage_update -- --ignored --nocapture`
#[cfg(all(test, target_os = "linux"))]
mod live_tests {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn live_appimage_update() {
        let dir = std::env::temp_dir().join(format!("gitstream-live-{}", std::process::id()));
        let data = dir.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let old = dir.join("GitStream_0.0.1_amd64.AppImage");
        std::fs::write(&old, "old").unwrap();
        unsafe {
            std::env::set_var("APPIMAGE", &old);
            std::env::set_var("XDG_DATA_HOME", &data);
        }
        assert_eq!(INSTALL.0, InstallKind::AppImage);

        let info = check("0.0.1").await.unwrap().expect("update found");
        assert_eq!(info.install_kind, InstallKind::AppImage, "{info:?}");
        let last = Mutex::new(None);
        download(|progress| *lock(&last) = Some(progress))
            .await
            .unwrap();
        let last = lock(&last).expect("progress reported");
        assert_eq!(last.done, last.total);

        let ready = lock(&READY).clone().unwrap();
        assert!(!ready.installed);
        assert!(old.exists());
        assert!(ready.path.is_file());
        let backup = dir.join("verified");
        std::fs::rename(&ready.path, &backup).unwrap();
        std::fs::write(&ready.path, "corrupt").unwrap();
        assert_eq!(install().await.unwrap_err(), "invalid_download");
        assert!(old.exists());
        std::fs::rename(&backup, &ready.path).unwrap();
        download(|_| panic!("verified cache should be reused"))
            .await
            .unwrap();
        install().await.unwrap();
        let ready = lock(&READY).clone().unwrap();
        assert!(ready.installed);
        assert!(!old.exists());
        assert_eq!(
            ready.path,
            dir.join(format!("GitStream_{}_amd64.AppImage", info.version))
        );
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&ready.path).unwrap().permissions().mode() & 0o777,
            0o755
        );
        let entry = std::fs::read_to_string(data.join("applications/GitStream.desktop")).unwrap();
        assert!(entry.contains(&ready.path.display().to_string()), "{entry}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
