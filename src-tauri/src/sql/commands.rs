use super::{execute, text, Askpass, ConnectionParams, Operation, Profile, Result, Rows};
use std::collections::{hash_map::Entry, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

const SERVICE: &str = "GitStream SQL";

#[derive(Default)]
pub struct SqlState {
    sessions: super::session::Sessions,
    running: Mutex<HashMap<String, CancellationToken>>,
    ssh: Mutex<HashMap<String, Arc<SshMaster>>>,
}

pub(super) struct SshMaster {
    config: super::Ssh,
    pub(super) clickhouse: super::clickhouse::Pool,
    #[cfg(unix)]
    directory: tempfile::TempDir,
}

#[cfg(unix)]
impl SshMaster {
    pub(super) fn socket(&self) -> PathBuf {
        self.directory.path().join("control")
    }
}

#[cfg(unix)]
impl Drop for SshMaster {
    fn drop(&mut self) {
        use std::process::Stdio;
        let socket = self.socket();
        if socket.exists() {
            let Ok(mut child) = crate::shell_env::command("ssh")
                .arg("-S")
                .arg(socket)
                .args(["-O", "exit", "--", &self.config.host])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            else {
                return;
            };
            let deadline = std::time::Instant::now() + std::time::Duration::from_millis(500);
            while matches!(child.try_wait(), Ok(None)) {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    }
}

impl SqlState {
    fn register(&self, request_id: String) -> Result<RequestGuard<'_>> {
        let cancel = CancellationToken::new();
        {
            let mut running = self.running.lock().unwrap();
            match running.entry(request_id.clone()) {
                Entry::Occupied(_) => return Err("Duplicate SQL request".into()),
                Entry::Vacant(slot) => slot.insert(cancel.clone()),
            };
        }
        Ok(RequestGuard {
            state: self,
            id: request_id,
            cancel,
        })
    }

    pub(super) fn ssh_master(&self, profile: &Profile) -> Result<Option<Arc<SshMaster>>> {
        let retired;
        let master = {
            let mut masters = self.ssh.lock().unwrap();
            let current = masters.get(&profile.id);
            if current.is_some_and(|master| Some(&master.config) == profile.ssh.as_ref()) {
                return Ok(current.cloned());
            }
            retired = masters.remove(&profile.id);
            if let Some(config) = &profile.ssh {
                #[cfg(unix)]
                let directory = tempfile::Builder::new()
                    .prefix("gs-ssh-")
                    .tempdir()
                    .map_err(text)?;
                let master = Arc::new(SshMaster {
                    config: config.clone(),
                    clickhouse: Default::default(),
                    #[cfg(unix)]
                    directory,
                });
                masters.insert(profile.id.clone(), master.clone());
                Some(master)
            } else {
                None
            }
        };
        drop(retired);
        Ok(master)
    }
}

struct RequestGuard<'a> {
    state: &'a SqlState,
    id: String,
    cancel: CancellationToken,
}

impl Drop for RequestGuard<'_> {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.state.running.lock().unwrap().remove(&self.id);
    }
}

async fn password_entry<T: Send + 'static>(
    id: String,
    operation: impl FnOnce(keyring::Entry) -> keyring::Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(move || keyring::Entry::new(SERVICE, &id).and_then(operation))
        .await
        .map_err(text)?
        .map_err(text)
}

#[tauri::command]
pub async fn sql_store_password(id: String, password: Option<String>) -> Result<()> {
    password_entry(id, move |entry| match password {
        Some(password) => entry.set_password(&password),
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error),
        },
    })
    .await
}

fn askpass(app: &AppHandle) -> Option<Askpass> {
    app.try_state::<crate::askpass::AskpassState>()
        .and_then(|state| {
            Some(Askpass {
                executable: std::env::current_exe().ok()?,
                address: state.addr.clone(),
                nonce: state.nonce.clone(),
            })
        })
}

#[tauri::command]
pub async fn sql_probe_ssh(
    app: AppHandle,
    state: State<'_, SqlState>,
    request_id: String,
    ssh: super::Ssh,
) -> Result<()> {
    let guard = state.register(request_id)?;
    super::transport::probe_ssh(&ssh, askpass(&app).as_ref(), &guard.cancel).await
}

#[tauri::command]
pub async fn sql_execute(
    app: AppHandle,
    state: State<'_, SqlState>,
    request_id: String,
    profile: Profile,
    operation: Operation,
    password: Option<String>,
    background: Option<bool>,
) -> Result<Rows> {
    profile.validate()?;
    let namespace = match operation {
        Operation::Query { .. } | Operation::Read { .. } | Operation::Session { .. } | Operation::Export { .. } => profile.namespace.clone(),
        _ => None,
    };
    if namespace.as_ref().is_some_and(|name| name.is_empty() || name.len() > 1024 || name.contains('\0')) {
        return Err("Invalid SQL namespace".into());
    }
    let profile = Profile {
        master: state.ssh_master(&profile)?,
        namespace,
        ..profile
    };
    let guard = state.register(request_id)?;
    let cancel = guard.cancel.clone();
    let password = match password {
        Some(password) => Some(password),
        None if profile.saved_password => Some(tokio::select! {
            _ = cancel.cancelled() => return Err(super::CANCELLED.into()),
            result = password_entry(profile.id.clone(), |entry| entry.get_password()) => result
                .map_err(|error| format!("Database password unavailable in the system keychain: {error}"))?
        }),
        None => None,
    };
    let askpass = askpass(&app).filter(|_| !background.unwrap_or(false));
    let runtime = tokio::runtime::Handle::current();
    let sessions = state.sessions.clone();
    tokio::task::spawn_blocking(move || {
        let params = ConnectionParams {
            profile: &profile,
            password: password.as_deref(),
            askpass: askpass.as_ref(),
        };
        if let Operation::Session { tab, open, sql } = operation {
            return runtime.block_on(sessions.run(params, tab, open, sql, cancel));
        }
        if let Operation::Backup(backup) = operation {
            return runtime.block_on(async {
                tokio::select! {
                    _=cancel.cancelled()=>Err(super::CANCELLED.into()),
                    result=backup.run(&profile,password.as_deref(),askpass.as_ref(),&cancel)=>result,
                }
            });
        }
        if let Operation::Migration(migration) = operation {
            return runtime.block_on(async {
                tokio::select! {
                    _=cancel.cancelled()=>Err(super::CANCELLED.into()),
                    result=migration.run(&profile,askpass.as_ref(),&cancel)=>result,
                }
            });
        }
        if let Operation::Export {sql,path,marker,delimiter,encoding} = operation {
            return runtime.block_on(async {
                tokio::select! {
                    _ = cancel.cancelled() => Err(super::CANCELLED.into()),
                    result = super::export::run(
                        params, sql, path, marker, delimiter, encoding.as_deref(), &cancel
                    ) => result
                }
            });
        }
        // The driver futures may borrow request data for the lifetime of a query.
        runtime.block_on(execute(
            &profile,
            password.as_deref(),
            askpass.as_ref(),
            operation,
            cancel,
        ))
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub fn sql_cancel(state: State<'_, SqlState>, request_id: String) {
    if let Some(cancel) = state.running.lock().unwrap().get(&request_id) {
        cancel.cancel();
    }
}

#[tauri::command]
pub async fn sql_disconnect(state: State<'_, SqlState>, id: String) -> Result<()> {
    state.sessions.close(&id, None);
    let master = state.ssh.lock().unwrap().remove(&id);
    let _ = tokio::task::spawn_blocking(move || drop(master)).await;
    Ok(())
}

#[tauri::command]
pub fn sql_close_session(state: State<'_, SqlState>, id: String, tab: String) {
    state.sessions.close(&id, Some(&tab));
}

#[tauri::command]
pub async fn sql_script_file(path: PathBuf, contents: Option<String>) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("sql"))
        {
            return Err("Expected .sql file".into());
        }
        let mut script = String::new();
        if let Some(contents) = contents {
            if contents.len() > 8 * 1024 * 1024 {
                return Err("Script exceeds 8 MiB".into());
            }
            std::fs::write(path, contents).map_err(text)?;
        } else {
            std::fs::File::open(path)
                .map_err(text)?
                .take(8 * 1024 * 1024 + 1)
                .read_to_string(&mut script)
                .map_err(text)?;
            if script.len() > 8 * 1024 * 1024 {
                return Err("Script exceeds 8 MiB".into());
            }
        }
        Ok(script)
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub async fn sql_write_csv(path: PathBuf, contents: String) -> Result<()> {
    tokio::task::spawn_blocking(move || std::fs::write(path, contents))
        .await
        .map_err(text)?
        .map_err(text)
}
