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
    let connection = connect_file(path, mode).map_err(text)?;
    collect(&connection, sql, limit, &cancel, None)
}

fn collect(
    connection: &Connection,
    sql: &str,
    limit: usize,
    cancel: &CancellationToken,
    mut csv: Option<&mut super::export::Csv>,
) -> Result<Rows> {
    let mut operation = || -> rusqlite::Result<Rows> {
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
        let write_error =
            |e: String| rusqlite::Error::ToSqlConversionFailure(std::io::Error::other(e).into());
        if let Some(writer) = &mut csv {
            writer.header(&result.columns).map_err(write_error)?;
        }
        let mut cursor = statement.query([])?;
        while let Some(row) = cursor.next()? {
            if csv.is_none() && !result.accepts_row(limit) {
                if can_stop {
                    break;
                }
                continue;
            }
            let values = (0..count)
                .map(|index| row.get_ref(index).map(cell))
                .collect::<rusqlite::Result<_>>()?;
            if let Some(writer) = &mut csv {
                writer.row(values).map_err(write_error)?;
            } else {
                result.push(values);
            }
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
            match &error {
                rusqlite::Error::SqlInputError { offset, .. } if *offset >= 0 => {
                    format!("{error} [SQL byte {offset}]")
                }
                _ => text(error),
            }
        }
    })
}

fn cell(value: ValueRef<'_>) -> Option<String> {
    match value {
        ValueRef::Null => None,
        ValueRef::Integer(value) => Some(value.to_string()),
        ValueRef::Real(value) => Some(value.to_string()),
        ValueRef::Text(value) => Some(String::from_utf8_lossy(value).into_owned()),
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

pub(super) enum Session {
    Local(Connection),
    Remote {
        child: tokio::process::Child,
        output: tokio::io::BufReader<tokio::process::ChildStdout>,
        path: String,
        mode: OpenMode,
    },
}

impl Session {
    pub fn new(profile: &Profile, askpass: Option<&Askpass>, mode: OpenMode) -> Result<Self> {
        let path = profile.path().to_owned();
        if let Some(ssh) = &profile.ssh {
            let helper = include_str!("sqlite_remote.py").replace('\'', "'\"'\"'");
            let mut command =
                transport::ssh_command(ssh, askpass, profile.control_path().as_deref());
            let mut child = command
                .arg("--")
                .arg(&ssh.host)
                .arg(format!("python3 -u -c '{helper}'"))
                .spawn()
                .map_err(text)?;
            let output =
                tokio::io::BufReader::new(child.stdout.take().ok_or("Missing SSH stdout")?);
            Ok(Self::Remote {
                child,
                output,
                path,
                mode,
            })
        } else {
            Ok(Self::Local(connect_file(&path, mode).map_err(text)?))
        }
    }

    pub async fn query(
        &mut self,
        sql: &str,
        cancel: &CancellationToken,
        mut csv: Option<&mut super::export::Csv>,
    ) -> Result<Rows> {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt};
        match self {
            Self::Local(connection) => collect(connection, sql, super::MAX_ROWS, cancel, csv),
            Self::Remote {
                child,
                output,
                path,
                mode,
            } => {
                let payload = serde_json::json!({"persistent":true, "path":path,"mode":mode,
                    "sql":sql,"limit":super::MAX_ROWS,"export":csv.is_some()});
                let input = child.stdin.as_mut().ok_or("Missing SSH stdin")?;
                input
                    .write_all(payload.to_string().as_bytes())
                    .await
                    .map_err(transport::ssh_error)?;
                input.write_all(b"\n").await.map_err(transport::ssh_error)?;
                loop {
                    let mut line = Vec::new();
                    (&mut *output)
                        .take((MAX_RESPONSE_BYTES + 1) as u64)
                        .read_until(b'\n', &mut line)
                        .await
                        .map_err(transport::ssh_error)?;
                    if !line.ends_with(b"\n") {
                        return Err(transport::ssh_error("Incomplete SQLite response"));
                    }
                    let value: serde_json::Value = serde_json::from_slice(&line).map_err(text)?;
                    if let Some(error) = value.get("error").and_then(|v| v.as_str()) {
                        return Err(error.into());
                    }
                    if let Some(writer) = &mut csv {
                        if value.is_null() {
                            return Ok(Rows::default());
                        }
                        writer.row(serde_json::from_value(value).map_err(text)?)?;
                    } else {
                        return serde_json::from_value(value).map_err(text);
                    }
                }
            }
        }
    }
}

pub(super) async fn backup(
    profile: &Profile,
    askpass: Option<&Askpass>,
    path: &std::path::Path,
    restore: Option<&std::path::Path>,
    cancel: &CancellationToken,
) -> Result<()> {
    let source = if restore.is_some() {
        path.to_path_buf()
    } else {
        profile.path().into()
    };
    let destination = restore.unwrap_or(path).to_path_buf();
    if destination.as_os_str().is_empty() || source == destination {
        return Err("Choose a separate SQLite file".into());
    }
    if let Some(ssh) = &profile.ssh {
        let helper = include_str!("sqlite_backup.py").replace('\'', "'\"'\"'");
        let mut command = transport::ssh_command(ssh, askpass, profile.control_path().as_deref());
        command
            .arg("--")
            .arg(&ssh.host)
            .arg(format!("python3 -u -c '{helper}'"));
        let payload =
            serde_json::to_vec(&serde_json::json!({"source":source,"destination":destination}))
                .map_err(text)?;
        return tokio::select! {
            _=cancel.cancelled()=>Err(CANCELLED.into()),
            result=remote(command,payload)=>result.map(|_|()),
        };
    }
    let source = source.to_str().ok_or("Invalid SQLite source path")?;
    let input = connect_file(source, OpenMode::ReadOnly).map_err(text)?;
    let temp =
        tempfile::NamedTempFile::new_in(destination.parent().ok_or("Missing backup directory")?)
            .map_err(text)?;
    {
        let mut output = Connection::open(temp.path()).map_err(text)?;
        {
            let backup = rusqlite::backup::Backup::new(&input, &mut output).map_err(text)?;
            let start = std::time::Instant::now();
            loop {
                if cancel.is_cancelled() {
                    return Err(CANCELLED.into());
                }
                if start.elapsed() > Duration::from_secs(900) {
                    return Err("SQLite backup timed out".into());
                }
                match backup.step(200).map_err(text)? {
                    rusqlite::backup::StepResult::Done => break,
                    _ => std::thread::sleep(Duration::from_millis(10)),
                }
            }
        }
        // The archive must stay readable after it is moved away from its sidecar files.
        let journal = output
            .query_row("PRAGMA journal_mode=DELETE", [], |row| {
                row.get::<_, String>(0)
            })
            .map_err(text)?;
        if journal != "delete" {
            return Err("Could not normalize the SQLite archive journal".into());
        }
        let check = output
            .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
            .map_err(text)?;
        if check != "ok" {
            return Err(check);
        }
    }
    temp.as_file().sync_all().map_err(text)?;
    temp.persist_noclobber(destination).map_err(text)?;
    Ok(())
}
