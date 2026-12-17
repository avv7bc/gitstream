//! IMAP runs on blocking workers. Each account owns its connection and a
//! separate cache. Only the opaque account id is accepted after setup.
mod cache;
mod mime;
mod server;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

type Result<T> = std::result::Result<T, &'static str>;
type Client = imap::Session<native_tls::TlsStream<std::net::TcpStream>>;
type Account = Arc<Mutex<Option<Client>>>;
static ACCOUNTS: LazyLock<Mutex<HashMap<String, Account>>> = LazyLock::new(Default::default);

#[derive(Deserialize, Serialize)]
pub struct Credentials {
    host: String,
    port: u16,
    username: String,
    password: String,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Filter {
    All,
    Unseen,
    Starred,
}

#[derive(Deserialize)]
pub struct MessageId {
    folder: String,
    validity: u32,
    uid: u32,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Request {
    Cached {
        folder: String,
        filter: Filter,
        page: u32,
    },
    Sync {
        #[serde(default)]
        search: String,
        folder: String,
        filter: Filter,
        page: u32,
    },
    Body {
        message: MessageId,
    },
    Save {
        message: MessageId,
        index: usize,
    },
    Seen {
        folder: String,
        validity: u32,
        uids: Vec<u32>,
        value: bool,
    },
    Star {
        message: MessageId,
        value: bool,
    },
    Move {
        message: MessageId,
        destination: String,
    },
    Remove,
}

fn entry(id: &str) -> Result<keyring::Entry> {
    keyring::Entry::new("com.gitstream.app.email", id).map_err(|_| "keyring")
}

fn account(id: &str) -> Result<Account> {
    if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid");
    }
    Ok(ACCOUNTS
        .lock()
        .map_err(|_| "internal")?
        .entry(id.into())
        .or_default()
        .clone())
}

#[tauri::command]
pub async fn mail_connect(credentials: Credentials) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = server::login(&credentials)?;
        session.examine("INBOX").map_err(|_| "mailbox")?;
        let mut random = [0; 16];
        getrandom::getrandom(&mut random).map_err(|_| "internal")?;
        let id = format!("{:032x}", u128::from_be_bytes(random));
        // Bind the password to its original endpoint. No IPC reading a saved
        // credential or redirecting it to a different IMAP host.
        entry(&id)?
            .set_password(&serde_json::to_string(&credentials).map_err(|_| "internal")?)
            .map_err(|_| "keyring")?;
        *account(&id)?.lock().map_err(|_| "internal")? = Some(session);
        Ok(id)
    })
    .await
    .map_err(|_| "internal")?
}

#[tauri::command]
pub async fn mail_request(app: AppHandle, id: String, request: Request) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || handle(&app, &id, request))
        .await
        .map_err(|_| "internal")?
}

fn handle(app: &AppHandle, id: &str, request: Request) -> Result<Value> {
    let account = account(id)?;
    let mut slot = account.lock().map_err(|_| "internal")?;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "cache")?
        .join("mail");
    let file = dir.join(format!("{id}.sqlite"));
    if matches!(request, Request::Remove) {
        slot.take();
        match entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => (),
            _ => return Err("keyring"),
        }
        if file.exists() {
            std::fs::remove_file(file).map_err(|_| "cache")?;
        }
        return Ok(Value::Null);
    }
    let db = cache::open(&file)?;
    if let Request::Cached {
        folder,
        filter,
        page,
    } = &request
    {
        return cache::page(&db, folder, *filter, *page);
    }
    if let Request::Body { message } | Request::Save { message, .. } = &request {
        if let Some(raw) = cache::read(&db, message)? {
            drop(db);
            drop(slot);
            return display(app, &raw, &request);
        }
    }
    if slot.as_mut().is_some_and(|s| s.noop().is_err()) {
        slot.take();
    }
    if slot.is_none() {
        let secret = entry(id)?.get_password().map_err(|_| "keyring")?;
        *slot = Some(server::login(
            &serde_json::from_str(&secret).map_err(|_| "keyring")?,
        )?);
    }
    let client = slot.as_mut().ok_or("internal")?;
    match &request {
        Request::Sync {
            search,
            folder,
            filter,
            page,
        } => {
            let data = server::sync(client, folder, *filter, *page, search)?;
            if search.is_empty() {
                cache::store(&db, folder, *filter, *page, &data)?;
            }
            Ok(data)
        }
        Request::Body { message } | Request::Save { message, .. } => {
            let raw = server::download(client, message)?;
            cache::put(&db, message, &raw)?;
            drop(db);
            drop(slot);
            display(app, &raw, &request)
        }
        Request::Seen {
            folder,
            validity,
            uids,
            value,
        } => {
            server::flag(client, folder, *validity, uids, "\\Seen", *value)?;
            cache::change(&db, folder, *validity, uids, Some(("seen", *value)))?;
            Ok(Value::Null)
        }
        Request::Star { message: m, value } => {
            server::flag(client, &m.folder, m.validity, &[m.uid], "\\Flagged", *value)?;
            cache::change(
                &db,
                &m.folder,
                m.validity,
                &[m.uid],
                Some(("starred", *value)),
            )?;
            Ok(Value::Null)
        }
        Request::Move {
            message: m,
            destination,
        } => {
            server::move_to(client, m, destination)?;
            cache::change(&db, &m.folder, m.validity, &[m.uid], None)?;
            Ok(Value::Null)
        }
        _ => Err("invalid"),
    }
}

fn display(app: &AppHandle, raw: &[u8], request: &Request) -> Result<Value> {
    let parser = mail_parser::MessageParser::default();
    let mail = parser.parse(raw).ok_or("parse")?;
    if let Request::Save { index, .. } = request {
        let part = mail.attachments().nth(*index).ok_or("invalid")?;
        // Never allow an attachment name or a webview argument to select a path.
        let name = mime::filename(part.attachment_name());
        if let Some(path) = app.dialog().file().set_file_name(name).blocking_save_file() {
            std::fs::write(path.into_path().map_err(|_| "save")?, part.decoded())
                .map_err(|_| "save")?;
            return Ok(json!(true));
        }
        return Ok(json!(false));
    }
    Ok(mime::content(&mail))
}
