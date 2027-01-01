//! Почта: команды Tauri поверх Engine. Пароли и токены — в системном хранилище ключей.
mod actions;
pub use actions::*;
mod engine;
mod gitref;
mod google;
mod net;
mod parse;
mod smtp;
mod store;
mod types;
mod utf7;
mod wire;

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use engine::Engine;
use types::*;

const KEYRING_SERVICE: &str = "GitStream mail";

/// Если кэш или список учёток не открылись, приложение всё равно работает:
/// ошибку показывает раздел почты.
pub struct MailState(Result<Engine, MailError>);

impl MailState {
    pub fn open(app: &AppHandle) -> Self {
        let dirs = app.path().app_config_dir().and_then(|c| app.path().app_data_dir().map(|d| (c, d)));
        Self(match dirs {
            Ok((c, d)) => Engine::open(&c, &d),
            Err(e) => Err(MailError::new("input", e.to_string())),
        })
    }
    fn get(&self) -> Res<&Engine> {
        self.0.as_ref().map_err(Clone::clone)
    }
}

// keyring обращается к D-Bus синхронно — в отдельном потоке, чтобы не держать runtime.
async fn keyring<T: Send + 'static>(id: &str, f: impl FnOnce(keyring::Entry) -> keyring::Result<T> + Send + 'static) -> Res<T> {
    let id = id.to_string();
    tokio::task::spawn_blocking(move || keyring::Entry::new(KEYRING_SERVICE, &id).and_then(f))
        .await
        .map_err(|e| MailError::new("keyring", e.to_string()))?
        .map_err(|e| MailError::new("keyring", e.to_string()))
}

async fn unlock(e: &Engine, id: &str) -> Res<()> {
    if e.account(id)?.auth == Auth::Password && e.password(id).is_none() {
        let p = keyring(id, |k| k.get_password()).await.map_err(|x| MailError::new("auth", format!("Password is not available: {}", x.message)))?;
        e.set_password(id, &p);
    }
    Ok(())
}

/// Запоминает пароль. false — хранилище ключей недоступно, пароль проживёт до выхода.
async fn remember(e: &Engine, id: &str, password: String) -> bool {
    e.set_password(id, &password);
    keyring(id, move |k| k.set_password(&password)).await.is_ok()
}

#[tauri::command]
pub fn import_settings(
    app: AppHandle,
    state: State<'_, MailState>,
    settings: crate::settings::AppSettings,
    accounts: Vec<Account>,
) -> Result<(), String> {
    state.get().map_err(|e| e.message)?.import_accounts(accounts, || crate::settings::set_settings(app, settings))
}

#[tauri::command]
pub async fn mail_accounts(state: State<'_, MailState>) -> Res<Vec<AccountView>> {
    state.get()?.views()
}

#[derive(Serialize, Clone)]
struct ProbeStep {
    run: u32,
    step: String,
    detail: String,
}

#[derive(Serialize, Debug)]
pub struct ProbeError {
    step: &'static str,
    #[serde(flatten)]
    error: MailError,
}

#[tauri::command]
pub async fn mail_google_login(
    window: tauri::WebviewWindow,
    state: State<'_, MailState>,
    flow: String,
    import_client: bool,
    locale: String,
) -> Res<String> {
    state.get()?.google.login(window, flow, import_client, &locale).await
}

#[tauri::command]
pub fn mail_google_cancel(state: State<'_, MailState>, flow: String) -> Res<()> {
    state.get()?.google.cancel(&flow);
    Ok(())
}

#[tauri::command]
pub async fn mail_google_reconnect(state: State<'_, MailState>, id: String, flow: String) -> Res<bool> {
    let e = state.get()?;
    let mut a = e.account(&id)?;
    let switching = a.auth == Auth::Password;
    a.auth = Auth::Google;
    let token = e.google.probe_token(&flow, &a).await?;
    e.probe(&a, &token, |_, _| {}).await.map_err(|(_, x)| x)?;
    let grant = e.google.pending(&flow, &a)?;
    let saved = e.google.remember(&id, grant).await?;
    e.google.cancel(&flow);
    if switching {
        // Не теряем старый способ входа, если не удалось записать новый.
        if !saved {
            e.google.forget(&id);
            return Err(MailError::new("keyring", "Could not save Google credentials"));
        }
        if let Err(err) = e.update(a) {
            e.google.forget(&id);
            let _ = keyring(&format!("google:{id}"), |k| k.delete_credential()).await;
            return Err(err);
        }
        let _ = keyring(&id, |k| k.delete_credential()).await;
    }
    e.reset_login(&id);
    Ok(saved)
}

#[tauri::command]
pub async fn mail_probe(app: AppHandle, state: State<'_, MailState>, account: Account, password: String, flow: Option<String>, run: u32) -> Result<(), ProbeError> {
    let e = state.get().map_err(|error| ProbeError { step: "connect", error })?;
    let secret = match account.auth {
        Auth::Password => password,
        Auth::Google => e.google.probe_token(flow.as_deref().unwrap_or_default(), &account).await
            .map_err(|error| ProbeError { step: "login", error })?,
    };
    e.probe(&account, &secret, |step, detail| {
        let _ = app.emit("mail_probe", ProbeStep { run, step: step.into(), detail: detail.into() });
    })
    .await
    .map_err(|(step, error)| ProbeError { step, error })
}

#[derive(Serialize)]
pub struct Added {
    account: Account,
    password_saved: bool,
}

#[tauri::command]
pub async fn mail_add_account(state: State<'_, MailState>, account: Account, password: String, flow: Option<String>) -> Res<Added> {
    let e = state.get()?;
    let flow = flow.unwrap_or_default();
    let grant = match account.auth {
        Auth::Google => Some(e.google.pending(&flow, &account)?),
        Auth::Password => None,
    };
    let account = e.add(account)?;
    let password_saved = if let Some(grant) = grant {
        e.google.cancel(&flow);
        e.google.remember(&account.id, grant).await?
    } else {
        remember(e, &account.id, password).await
    };
    Ok(Added { account, password_saved })
}

#[tauri::command]
pub fn mail_set_default_days(state: State<'_, MailState>, days: u32) -> Res<()> {
    state.get()?.set_default_days(days)
}

#[tauri::command]
pub async fn mail_update_account(state: State<'_, MailState>, account: Account) -> Res<()> {
    let e = state.get()?;
    let old = e.account(&account.id)?;
    if old.auth != account.auth || old.email != account.email {
        return Err(MailError::new("input", "Account identity cannot be changed"));
    }
    if account.auth == Auth::Google { google::check_account(&account)?; }
    e.update(account)
}

/// Новый пароль принимается только после успешного входа.
#[tauri::command]
pub async fn mail_set_password(state: State<'_, MailState>, id: String, password: String) -> Res<bool> {
    let e = state.get()?;
    let a = e.account(&id)?;
    if a.auth != Auth::Password { return Err(MailError::new("input", "Use Google sign-in")); }
    e.probe(&a, &password, |_, _| {}).await.map_err(|(_, x)| x)?;
    Ok(remember(e, &id, password).await)
}

#[tauri::command]
pub async fn mail_remove_account(state: State<'_, MailState>, id: String) -> Res<()> {
    let e = state.get()?;
    let a = e.account(&id)?;
    e.remove(&id)?;
    if a.auth == Auth::Google {
        let _ = keyring(&format!("google:{id}"), |k| k.delete_credential()).await;
    }
    let _ = keyring(&id, |k| k.delete_credential()).await;
    Ok(())
}

// Плановый таймер работает независимо от IDLE, в том числе при разрывах.
#[tauri::command]
pub async fn mail_idle(app: AppHandle, state: State<'_, MailState>, account: String, enabled: bool) -> Res<()> {
    let e = state.get()?;
    if !enabled {
        e.set_watcher(&account, None);
        return Ok(());
    }
    e.account(&account)?;
    let id = account.clone();
    let task = tokio::spawn(async move {
        let state = app.state::<MailState>();
        let Ok(engine) = state.get() else { return };
        let mut delay = 5;
        let mut reconnecting = false;
        loop {
            if engine.account(&id).is_err() {
                break;
            }
            let changed = || {
                let _ = app.emit("mail_idle", &id);
            };
            let result = async {
                unlock(engine, &id).await?;
                engine
                    .watch_inbox(
                        &id,
                        || {
                            delay = 5;
                            if reconnecting {
                                changed();
                            }
                        },
                        changed,
                    )
                    .await
            }
            .await;
            // Нет IDLE в CAPABILITY — остаёмся на опросе.
            if result.is_ok() {
                break;
            }
            reconnecting = true;
            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
            delay = (delay * 2).min(300);
        }
    });
    e.set_watcher(&account, Some(task));
    Ok(())
}

#[derive(Serialize, Clone)]
struct SyncProgress {
    account: String,
    done: usize,
    total: usize,
}

#[tauri::command]
pub async fn mail_sync(app: AppHandle, state: State<'_, MailState>, account: String, folder: Option<String>, options: Option<SyncOptions>) -> Res<Vec<Message>> {
    let e = state.get()?;
    unlock(e, &account).await?;
    e.sync_with(&account, folder.as_deref(), &options.unwrap_or_default(), |done, total| {
        let _ = app.emit("mail_sync", SyncProgress { account: account.clone(), done, total });
    })
    .await
}

#[tauri::command]
pub async fn mail_cache_limit(state: State<'_, MailState>, mb: u32) -> Res<()> {
    state.get()?.set_cache_limit(mb)
}

#[tauri::command]
pub async fn mail_changes(state: State<'_, MailState>, after: Option<i64>, revisit: Option<Vec<(String, String, u32)>>) -> Res<Changes> {
    state.get()?.changes(after, revisit.as_deref().unwrap_or_default())
}

async fn raw(state: &MailState, account: &str, folder: &str, uid: u32) -> Res<Vec<u8>> {
    let e = state.get()?;
    // Кэшированные письма читаются и без пароля (нет сети, заблокировано хранилище).
    if let Some(raw) = e.cached_raw(account, folder, uid)? { return Ok(raw); }
    let locked = unlock(e, account).await;
    e.raw(account, folder, uid).await.map_err(|x| locked.err().unwrap_or(x))
}

#[tauri::command]
pub async fn mail_body(state: State<'_, MailState>, account: String, folder: String, uid: u32, allow_images: bool) -> Res<Body> {
    let bytes = raw(&state, &account, &folder, uid).await?;
    tokio::task::spawn_blocking(move || parse::body(&bytes, allow_images))
        .await
        .map_err(|e| MailError::new("input", e.to_string()))
}

#[tauri::command]
pub async fn mail_set_flags(state: State<'_, MailState>, account: String, folder: String, uids: Vec<u32>, seen: Option<bool>, flagged: Option<bool>) -> Res<()> {
    let e = state.get()?;
    unlock(e, &account).await?;
    e.set_flags(&account, &folder, &uids, seen, flagged).await
}

#[tauri::command]
pub async fn mail_move(state: State<'_, MailState>, account: String, folder: String, uids: Vec<u32>, target: String) -> Res<String> {
    let e = state.get()?;
    unlock(e, &account).await?;
    e.move_to(&account, &folder, &uids, &target).await
}

#[tauri::command]
pub async fn mail_delete(state: State<'_, MailState>, account: String, folder: String, uids: Vec<u32>) -> Res<()> {
    let e = state.get()?;
    unlock(e, &account).await?;
    e.delete(&account, &folder, &uids).await
}

/// Возвращает предупреждение, если письмо ушло, а копия не сохранилась.
#[tauri::command]
pub async fn mail_send(state: State<'_, MailState>, letter: Outgoing) -> Res<Option<MailError>> {
    let e = state.get()?;
    unlock(e, &letter.account).await?;
    e.send(&letter).await
}

#[tauri::command]
pub async fn mail_save_draft(state: State<'_, MailState>, letter: Outgoing) -> Res<()> {
    let e = state.get()?;
    unlock(e, &letter.account).await?;
    e.save_draft(&letter).await
}

/// Сохраняет вложение по выбранному пути; без пути — в «Загрузки» под свободным именем.
#[tauri::command]
pub async fn mail_save_attachment(app: AppHandle, state: State<'_, MailState>, account: String, folder: String, uid: u32, index: usize, path: Option<String>) -> Res<String> {
    let raw = raw(&state, &account, &folder, uid).await?;
    let (name, data) = parse::attachment(&raw, index).ok_or_else(|| MailError::new("input", "No such attachment"))?;
    let err = |e: std::io::Error| MailError::new("input", e.to_string());
    if let Some(p) = path {
        std::fs::write(&p, data).map_err(err)?;
        return Ok(p);
    }
    let dir = app.path().download_dir().map_err(|e| MailError::new("input", e.to_string()))?;
    write_new(&dir, &parse::safe_name(&name), &data).map(|p| p.to_string_lossy().into_owned()).map_err(err)
}

/// Не перезаписывает существующие файлы: «отчёт.pdf» → «отчёт (1).pdf».
fn write_new(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write;
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    for i in 0..1000 {
        let p = dir.join(if i == 0 { name.to_string() } else { format!("{stem} ({i}){ext}") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => return f.write_all(data).map(|_| p),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("Too many files with this name"))
}

/// Применяет патч из письма (вложение или само письмо) через `git am`.
#[tauri::command]
pub async fn mail_apply_patch(state: State<'_, MailState>, account: String, folder: String, uid: u32, message_id: String, index: Option<usize>, repo_path: String) -> Res<String> {
    let raw = raw(&state, &account, &folder, uid).await?;
    if parse::meta(&raw).message_id != message_id {
        return Err(MailError::new("folderChanged", "Message changed"));
    }
    let patch = match index {
        Some(i) => parse::attachment(&raw, i).ok_or_else(|| MailError::new("input", "No such attachment"))?.1,
        None => raw,
    };
    tokio::task::spawn_blocking(move || crate::git::mail_patch::apply(Path::new(&repo_path), &patch))
        .await
        .map_err(|e| MailError::new("input", e.to_string()))?
        .map_err(|e| MailError::new("input", e.to_string()))
}

/// Коммит в виде файла .patch — чтобы приложить к письму.
#[tauri::command]
pub async fn mail_format_patch(repo_path: String, oid: String) -> Res<String> {
    tokio::task::spawn_blocking(move || crate::git::mail_patch::format(Path::new(&repo_path), &oid))
        .await
        .map_err(|e| MailError::new("input", e.to_string()))?
        .map_err(|e| MailError::new("input", e.to_string()))
}

#[derive(Serialize)]
pub struct RepoSlug {
    path: String,
    host: String,
    slug: String,
}

/// Какому локальному репозиторию соответствует "owner/repo" из письма.
#[tauri::command]
pub async fn mail_repo_slugs(paths: Vec<String>) -> Res<Vec<RepoSlug>> {
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for path in paths {
            for r in crate::git::query::remote_urls(Path::new(&path)).unwrap_or_default() {
                if let Some((host, slug)) = gitref::slug_of_remote(&r.url) {
                    out.push(RepoSlug { path: path.clone(), host, slug });
                }
            }
        }
        out
    })
    .await
    .map_err(|e| MailError::new("input", e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downloads_never_overwrite() {
        let d = std::env::temp_dir().join(format!("gs-mail-dl-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let a = write_new(&d, "a.txt", b"1").unwrap();
        let b = write_new(&d, "a.txt", b"2").unwrap();
        assert_eq!((std::fs::read(&a).unwrap(), std::fs::read(&b).unwrap()), (b"1".to_vec(), b"2".to_vec()));
        assert_eq!(b.file_name().unwrap(), "a (1).txt");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
