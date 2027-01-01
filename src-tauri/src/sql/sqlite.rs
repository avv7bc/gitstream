use super::{
    read_bounded, text, transport, Askpass, Column, Operation, Profile, Result, Rows, CANCELLED,
    MAX_RESPONSE_BYTES,
};
use rusqlite::hooks::{AuthAction, Authorization};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Serialize)]
pub(super) enum OpenMode {
    #[serde(rename = "ro")]
    ReadOnly,
    #[serde(rename = "rw")]
    ReadWrite,
    #[serde(rename = "rwc")]
    Create,
}

impl OpenMode {
    pub(super) fn for_operation(read_only: bool, op: &Operation) -> Self {
        if read_only {
            return Self::ReadOnly;
        }
        match op {
            Operation::Probe {
                create_if_missing: true,
            }
            | Operation::Objects {
                offset: 0,
                create_if_missing: true,
            } => Self::Create,
            Operation::Query { .. } => Self::ReadWrite,
            _ => Self::ReadOnly,
        }
    }
}

#[derive(Serialize)]
struct Request<'a> {
    path: &'a str,
    sql: &'a str,
    limit: usize,
    mode: OpenMode,
}

pub fn run(
    profile: &Profile,
    askpass: Option<&Askpass>,
    sql: &str,
    limit: usize,
    mode: OpenMode,
    cancel: &CancellationToken,
) -> impl std::future::Future<Output = Result<Rows>> + Send + 'static {
    let path = profile.path().to_owned();
    let sql = sql.to_owned();
    let cancel = cancel.clone();
    let ssh_request = profile.ssh.as_ref().map(|ssh| {
        // File paths and SQL are passed to the fixed remote command over stdin as JSON.
        let helper = include_str!("sqlite_remote.py").replace('\'', "'\"'\"'");
        let mut command = transport::ssh_command(ssh, askpass, profile.control_path().as_deref());
        command
            .arg("--")
            .arg(&ssh.host)
            .arg(format!("python3 -u -c '{helper}'"));
        let payload = serde_json::to_vec(&Request {
            path: &path,
            sql: &sql,
            limit,
            mode,
        });
        (command, payload)
    });
    async move {
        if let Some((command, payload)) = ssh_request {
            return tokio::select! {
                _ = cancel.cancelled() => Err(CANCELLED.into()),
                result = remote(command, payload.map_err(text)?) => result
            };
        }
        tokio::task::spawn_blocking(move || local(&path, &sql, limit, mode, cancel))
            .await
            .map_err(text)?
    }
}

fn connect_file(path: &str, mode: OpenMode) -> rusqlite::Result<Connection> {
    let flags = match mode {
        OpenMode::ReadOnly => OpenFlags::SQLITE_OPEN_READ_ONLY,
        OpenMode::ReadWrite => OpenFlags::SQLITE_OPEN_READ_WRITE,
        OpenMode::Create => OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    };
    let connection = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    connection.busy_timeout(Duration::from_secs(3))?;
    // SQLite leaves a new file empty until the first write transaction.
    if matches!(mode, OpenMode::Create)
        && connection.query_row("PRAGMA page_count", [], |row| row.get::<_, i64>(0))? == 0
    {
        connection.execute_batch("BEGIN IMMEDIATE; COMMIT;")?;
    }
    Ok(connection)
}

fn local(
    path: &str,
    sql: &str,
    limit: usize,
    mode: OpenMode,
    cancel: CancellationToken,
) -> Result<Rows> {
    let operation = || -> rusqlite::Result<Rows> {
        let connection = connect_file(path, mode)?;
        let token = cancel.clone();
        connection.progress_handler(1_000, Some(move || token.is_cancelled()));
        connection.authorizer(Some(
            |context: rusqlite::hooks::AuthContext<'_>| match context.action {
                AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
                _ => Authorization::Allow,
            },
        ));
        let mut statement = connection.prepare(sql)?;
        let columns: Vec<_> = statement
            .column_names()
            .into_iter()
            .map(|name| Column {
                name: name.into(),
                data_type: None,
            })
            .collect();
        if columns.is_empty() {
            return Ok(Rows {
                affected: Some(statement.execute([])? as u64),
                ..Rows::default()
            });
        }
        let count = columns.len();
        let mut result = Rows {
            columns,
            ..Rows::default()
        };
        let can_stop = statement.readonly();
        let mut cursor = statement.query([])?;
        while let Some(row) = cursor.next()? {
            if !result.accepts_row(limit) {
                if can_stop {
                    break;
                }
                continue;
            }
            let values = (0..count)
                .map(|index| row.get_ref(index).map(cell))
                .collect::<rusqlite::Result<_>>()?;
            result.push(values);
        }
        Ok(result)
    };
    if cancel.is_cancelled() {
        return Err(CANCELLED.into());
    }
    operation().map_err(|error| {
        if cancel.is_cancelled() {
            CANCELLED.into()
        } else {
            text(error)
        }
    })
}

fn cell(value: ValueRef<'_>) -> Option<String> {
    match value {
        ValueRef::Null => None,
        ValueRef::Integer(value) => Some(value.to_string()),
        ValueRef::Real(value) => Some(value.to_string()),
        ValueRef::Text(value) => Some(
            String::from_utf8_lossy(&value[..value.len().min(super::MAX_CELL_BYTES + 4)])
                .into_owned(),
        ),
        ValueRef::Blob(value) => Some(format!("[BLOB · {} bytes]", value.len())),
    }
}

async fn remote(mut command: tokio::process::Command, payload: Vec<u8>) -> Result<Rows> {
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start OpenSSH: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("Missing SSH stdin")?;
    let stdout = child.stdout.take().ok_or("Missing SSH stdout")?;
    let stderr = child.stderr.take().ok_or("Missing SSH stderr")?;
    let output = tokio::spawn(read_bounded(stdout, MAX_RESPONSE_BYTES));
    let error = tokio::spawn(read_bounded(stderr, 32 * 1024));
    let _output_guard = transport::AbortOnDrop(output.abort_handle());
    let _error_guard = transport::AbortOnDrop(error.abort_handle());

    // Keep stdin open so the remote progress handler can observe cancellation.
    let written = async {
        stdin.write_all(&payload).await?;
        stdin.write_all(b"\n").await
    }
    .await;
    let status = child.wait().await.map_err(text)?;
    let output = output.await.map_err(text)?.map_err(text)?;
    let error = error.await.map_err(text)?.map_err(text)?;
    if !status.success() {
        let detail = String::from_utf8_lossy(&error);
        if status.code() == Some(255) || status.code().is_none() {
            return Err(transport::ssh_error(detail.trim()));
        }
        return Err(format!("SQLite over SSH: {}", detail.trim()));
    }
    written.map_err(transport::ssh_error)?;
    serde_json::from_slice(&output)
        .map_err(|error| format!("Invalid response from remote SQLite: {error}"))
}
