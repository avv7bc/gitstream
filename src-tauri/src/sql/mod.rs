mod backup;
mod catalog;
mod clickhouse;
mod export;
mod migrate;
mod postgres;
mod session;
mod sqlite;
mod transport;

pub mod commands;

#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::io;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

pub type Result<T> = std::result::Result<T, String>;
const MAX_ROWS: usize = 1_000;
const MAX_ERROR_BYTES: usize = 8_192;
const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const QUERY_TIMEOUT: Duration = Duration::from_secs(60);
const CANCELLED: &str = "SQL query cancelled";

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Postgres,
    Clickhouse,
    Sqlite,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    #[default]
    Off,
    Tls,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SshAuth {
    Agent,
    Key,
    Password,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Ssh {
    host: String,
    port: u16,
    user: String,
    auth: SshAuth,
    key_path: Option<String>,
    #[serde(default)]
    forward_only: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    engine: Engine,
    host: Option<String>,
    port: Option<u16>,
    database: Option<String>,
    user: Option<String>,
    path: Option<String>,
    security: Security,
    read_only: bool,
    pub saved_password: bool,
    ssh: Option<Ssh>,
    #[serde(skip)]
    master: Option<Arc<commands::SshMaster>>,
    namespace: Option<String>,
}

#[derive(Clone)]
pub struct Askpass {
    pub executable: std::path::PathBuf,
    pub address: String,
    pub nonce: String,
}

#[derive(Clone, Copy)]
struct ConnectionParams<'a> {
    profile: &'a Profile,
    password: Option<&'a str>,
    askpass: Option<&'a Askpass>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Operation {
    Probe {
        #[serde(default)]
        create_if_missing: bool,
    },
    Objects {
        #[serde(default)]
        offset: usize,
        #[serde(default)]
        create_if_missing: bool,
    },
    Columns {
        schema: String,
        table: String,
    },
    Details {
        schema: String,
        table: String,
        object_kind: String,
        object_id: Option<u32>,
        section: catalog::Section,
    },
    Session {
        tab: String,
        open: bool,
        sql: String,
    },
    Backup(backup::Backup),
    Migration(migrate::Migration),
    Read {
        sql: String,
    },
    Export {
        sql: String,
        path: std::path::PathBuf,
        marker: String,
        delimiter: Option<char>,
        encoding: Option<String>,
    },
    Search {
        term: String,
        offset: usize,
    },
    Query {
        sql: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    name: String,
    data_type: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rows {
    columns: Vec<Column>,
    rows: Vec<Vec<Option<String>>>,
    affected: Option<u64>,
    truncated: bool,
    #[serde(skip)]
    bytes: usize,
}

impl Rows {
    fn accepts_row(&mut self, limit: usize) -> bool {
        self.truncated |= self.rows.len() >= limit;
        !self.truncated
    }

    fn push(&mut self, row: Vec<Option<String>>) {
        let size = row.iter().flatten().map(String::len).sum::<usize>();
        if self.bytes.saturating_add(size) > MAX_RESPONSE_BYTES {
            self.truncated = true;
        } else {
            self.bytes += size;
            self.rows.push(row);
        }
    }
}

fn short_cell(mut value: String) -> String {
    if value.len() > MAX_ERROR_BYTES {
        let mut end = MAX_ERROR_BYTES;
        while !value.is_char_boundary(end) {
            end -= 1;
        }
        value.truncate(end);
        value.push('…');
        value.shrink_to_fit();
    }
    value
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && !host.starts_with('-')
        && (host.parse::<std::net::IpAddr>().is_ok()
            || host
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_')))
}

impl Ssh {
    fn validate(&self) -> Result<()> {
        if !valid_host(&self.host)
            || self.port == 0
            || self.user.is_empty()
            || !self.user.bytes().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_' | b'@' | b'\\')
            })
        {
            return Err("An SSH host, port and user are required".into());
        }
        if matches!(self.auth, SshAuth::Key)
            && self
                .key_path
                .as_deref()
                .is_none_or(|path| path.trim().is_empty())
        {
            return Err("An SSH private key path is required".into());
        }
        Ok(())
    }
}

impl Profile {
    fn control_path(&self) -> Option<std::path::PathBuf> {
        #[cfg(unix)]
        return self.master.as_ref().map(|master| master.socket());
        #[cfg(not(unix))]
        None
    }

    fn validate(&self) -> Result<()> {
        if self.id.is_empty() || self.id.len() > 128 {
            return Err("Invalid SQL source ID".into());
        }
        if self.engine == Engine::Sqlite {
            if self
                .path
                .as_deref()
                .is_none_or(|path| path.trim().is_empty() || path.contains('\0'))
            {
                return Err("A SQLite file path is required".into());
            }
        } else if self.host.as_deref().is_none_or(|host| !valid_host(host))
            || self.port.is_none_or(|port| port == 0)
            || self.database.as_deref().is_none_or(str::is_empty)
            || self.user.as_deref().is_none_or(str::is_empty)
        {
            return Err("A database host, port, database and user are required".into());
        }
        if let Some(ssh) = &self.ssh {
            ssh.validate()?;
        }
        Ok(())
    }

    fn host(&self) -> &str {
        self.host.as_deref().unwrap_or_default()
    }

    fn port(&self) -> u16 {
        self.port.unwrap_or_default()
    }

    fn database(&self) -> &str {
        if self.engine == Engine::Clickhouse {
            if let Some(namespace) = &self.namespace {
                return namespace;
            }
        }
        self.database.as_deref().unwrap_or_default()
    }

    fn user(&self) -> &str {
        self.user.as_deref().unwrap_or_default()
    }

    fn path(&self) -> &str {
        self.path.as_deref().unwrap_or_default()
    }

    fn tls(&self) -> bool {
        matches!(self.security, Security::Tls)
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn tls_config() -> rustls::ClientConfig {
    static CONFIG: OnceLock<rustls::ClientConfig> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let mut store = rustls::RootCertStore::empty();
            store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            store.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
            rustls::ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .expect("rustls defaults")
            .with_root_certificates(store)
            .with_no_client_auth()
        })
        .clone()
}

async fn read_bounded<R: tokio::io::AsyncRead + Unpin>(
    reader: R,
    limit: usize,
) -> io::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    let mut bytes = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    if bytes.len() > limit {
        return Err(io::Error::other("SQL response exceeded the size limit"));
    }
    Ok(bytes)
}

fn quoted(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn query_for(engine: Engine, op: Operation) -> Result<(String, usize, bool)> {
    let read = matches!(op, Operation::Read { .. });
    let sql = match op {
        Operation::Session { .. }
        | Operation::Export { .. }
        | Operation::Backup(_)
        | Operation::Migration(_) => return Err("Invalid SQL operation".into()),
        Operation::Search { term, offset } => catalog::search(engine, &term, offset)?,
        Operation::Probe { .. } => {
            let probe = if engine == Engine::Sqlite {
                "SELECT (SELECT count(*) FROM sqlite_schema) IS NOT NULL"
            } else {
                "SELECT 1"
            };
            return Ok((probe.into(), 1, true));
        }
        Operation::Read { sql } | Operation::Query { sql } => {
            if sql.trim().is_empty() || sql.len() > 1024 * 1024 {
                return Err("SQL must contain between 1 byte and 1 MiB".into());
            }
            return Ok((sql, MAX_ROWS, read));
        }
        Operation::Objects { offset, .. } => {
            let catalog = catalog::objects(engine);
            let catalog = if engine == Engine::Clickhouse {
                format!("SELECT * FROM ({catalog}) ORDER BY schema, kind, name")
            } else {
                catalog.to_owned()
            };
            format!("{catalog} LIMIT {} OFFSET {offset}", MAX_ROWS + 1)
        }
        Operation::Columns { schema, table } => catalog::columns(engine, &schema, &table),
        Operation::Details {
            schema,
            table,
            object_kind,
            object_id,
            section,
        } => catalog::details(engine, section, &schema, &table, &object_kind, object_id)?,
    };
    Ok((sql, MAX_ROWS, true))
}

async fn execute(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    op: Operation,
    cancel: CancellationToken,
) -> Result<Rows> {
    profile.validate()?;
    let sqlite_mode = sqlite::OpenMode::for_operation(profile.read_only, &op);
    let qualify_names = matches!(&op, Operation::Details {
        section: catalog::Section::Source, object_kind, ..
    } if object_kind == "table");
    let (sql, limit, introspection) = query_for(profile.engine, op)?;
    let read_only = profile.read_only || introspection;
    let operation = async {
        match profile.engine {
            Engine::Postgres => {
                postgres::run(
                    ConnectionParams {
                        profile,
                        password,
                        askpass,
                    },
                    &sql,
                    limit,
                    read_only,
                    qualify_names,
                    &cancel,
                )
                .await
            }
            Engine::Clickhouse => {
                tokio::select! {
                    _ = cancel.cancelled() => Err(CANCELLED.into()),
                    result = clickhouse::run(profile, password, askpass, &sql, limit, read_only) => result
                }
            }
            Engine::Sqlite => {
                sqlite::run(profile, askpass, &sql, limit, sqlite_mode, &cancel).await
            }
        }
    };
    match tokio::time::timeout(QUERY_TIMEOUT, operation).await {
        Ok(result) => result,
        Err(_) => {
            cancel.cancel();
            Err(transport::failure(profile, "SQL operation timed out"))
        }
    }
}
