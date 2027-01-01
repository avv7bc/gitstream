mod clickhouse;
mod postgres;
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
const MAX_CELL_BYTES: usize = 8_192;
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
}

#[derive(Clone)]
pub struct Askpass {
    pub executable: std::path::PathBuf,
    pub address: String,
    pub nonce: String,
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
        let row: Vec<_> = row.into_iter().map(|value| value.map(short_cell)).collect();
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
    if value.len() > MAX_CELL_BYTES {
        let mut end = MAX_CELL_BYTES;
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
    let sql = match op {
        Operation::Probe { .. } => {
            let probe = if engine == Engine::Sqlite {
                "SELECT (SELECT count(*) FROM sqlite_schema) IS NOT NULL"
            } else {
                "SELECT 1"
            };
            return Ok((probe.into(), 1, true));
        }
        Operation::Query { sql } => {
            if sql.trim().is_empty() || sql.len() > 1024 * 1024 {
                return Err("SQL must contain between 1 byte and 1 MiB".into());
            }
            return Ok((sql, MAX_ROWS, false));
        }
        Operation::Objects { offset, .. } => {
            let catalog = match engine {
                Engine::Postgres => "SELECT table_schema AS schema, table_name AS name, table_type AS kind \
                    FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') \
                    ORDER BY table_schema, table_name",
                Engine::Clickhouse => "SELECT database AS schema, name, engine AS kind FROM system.tables \
                    WHERE database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA') \
                    AND is_temporary = 0 ORDER BY database, name",
                Engine::Sqlite => "SELECT 'main' AS schema, name, type AS kind FROM sqlite_schema \
                    WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*' ORDER BY name",
            };
            format!("{catalog} LIMIT {} OFFSET {offset}", MAX_ROWS + 1)
        }
        Operation::Columns { schema, table } => match engine {
            Engine::Postgres => format!(
                "SELECT column_name AS name, data_type AS type, is_nullable AS nullable, \
                    column_default AS default_value FROM information_schema.columns \
                    WHERE table_schema = E{} AND table_name = E{} ORDER BY ordinal_position",
                quoted(&schema.replace('\\', "\\\\")),
                quoted(&table.replace('\\', "\\\\"))
            ),
            Engine::Clickhouse => format!(
                "SELECT name, type, default_kind, default_expression FROM system.columns \
                    WHERE database = '{}' AND table = '{}' ORDER BY position",
                clickhouse::escape_string(&schema),
                clickhouse::escape_string(&table)
            ),
            Engine::Sqlite => format!(
                "SELECT name, type, NOT [notnull] AS nullable, dflt_value AS default_value, pk \
                    FROM pragma_table_xinfo({})",
                quoted(&table)
            ),
        },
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
    let (sql, limit, introspection) = query_for(profile.engine, op)?;
    let read_only = profile.read_only || introspection;
    let operation = async {
        match profile.engine {
            Engine::Postgres => {
                postgres::run(profile, password, askpass, &sql, limit, read_only, &cancel).await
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
