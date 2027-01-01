use super::{execute, text, Askpass, Operation, Profile, Result, Rows};
use std::collections::{hash_map::Entry, HashMap};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

const SERVICE: &str = "GitStream SQL";

#[derive(Default)]
pub struct SqlState {
    running: Mutex<HashMap<String, CancellationToken>>,
    #[cfg(unix)]
    ssh: Mutex<HashMap<String, std::sync::Arc<SshMaster>>>,
}

#[cfg(unix)]
struct SshMaster {
    config: super::Ssh,
    directory: tempfile::TempDir,
}

#[cfg(unix)]
impl SshMaster {
    fn socket(&self) -> PathBuf {
        self.directory.path().join("control")
    }
}

#[cfg(unix)]
impl Drop for SshMaster {
    fn drop(&mut self) {
        use std::process::Stdio;
        let socket = self.socket();
        if socket.exists() {
            let _ = crate::shell_env::command("ssh")
                .arg("-S")
                .arg(socket)
                .args(["-O", "exit", "--", &self.config.host])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

#[cfg(unix)]
impl SqlState {
    fn ssh_master(&self, profile: &Profile) -> Result<Option<std::sync::Arc<SshMaster>>> {
        let retired;
        let master = {
            let mut masters = self.ssh.lock().unwrap();
            let current = masters.get(&profile.id);
            if current.is_some_and(|master| Some(&master.config) == profile.ssh.as_ref()) {
                return Ok(current.cloned());
            }
            retired = masters.remove(&profile.id);
            if let Some(config) = &profile.ssh {
                let directory = tempfile::Builder::new()
                    .prefix("gs-ssh-")
                    .tempdir()
                    .map_err(text)?;
                let master = std::sync::Arc::new(SshMaster {
                    config: config.clone(),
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

#[tauri::command]
pub async fn sql_execute(
    app: AppHandle,
    state: State<'_, SqlState>,
    request_id: String,
    profile: Profile,
    operation: Operation,
    password: Option<String>,
) -> Result<Rows> {
    profile.validate()?;
    #[cfg(unix)]
    let master = state.ssh_master(&profile)?;
    #[cfg(unix)]
    let profile = Profile {
        control_path: master.as_ref().map(|master| master.socket()),
        ..profile
    };
    let cancel = CancellationToken::new();
    {
        let mut running = state.running.lock().unwrap();
        match running.entry(request_id.clone()) {
            Entry::Occupied(_) => return Err("Duplicate SQL request".into()),
            Entry::Vacant(slot) => slot.insert(cancel.clone()),
        };
    }
    let _guard = RequestGuard {
        state: &state,
        id: request_id,
        cancel: cancel.clone(),
    };
    let password = match password {
        Some(password) => Some(password),
        None if profile.saved_password => Some(tokio::select! {
            _ = cancel.cancelled() => return Err(super::CANCELLED.into()),
            result = password_entry(profile.id.clone(), |entry| entry.get_password()) => result
                .map_err(|error| format!("Database password unavailable in the system keychain: {error}"))?
        }),
        None => None,
    };
    let askpass = app
        .try_state::<crate::askpass::AskpassState>()
        .and_then(|state| {
            Some(Askpass {
                executable: std::env::current_exe().ok()?,
                address: state.addr.clone(),
                nonce: state.nonce.clone(),
            })
        });
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        #[cfg(unix)]
        let _master = master;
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
    #[cfg(unix)]
    {
        let master = state.ssh.lock().unwrap().remove(&id);
        let _ = tokio::task::spawn_blocking(move || drop(master)).await;
    }
    #[cfg(not(unix))]
    let _ = (state, id);
    Ok(())
}

#[tauri::command]
pub async fn sql_write_csv(path: PathBuf, contents: String) -> Result<()> {
    tokio::task::spawn_blocking(move || std::fs::write(path, contents))
        .await
        .map_err(text)?
        .map_err(text)
}
