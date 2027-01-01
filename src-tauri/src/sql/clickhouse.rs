use super::{
    short_cell, text, tls_config, transport, Askpass, Column, Profile, Result, Rows,
    MAX_RESPONSE_BYTES,
};
use http_body_util::{BodyExt, Full};
use hyper::{body::Bytes, client::conn::http1, header, Request};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub fn escape_string(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

#[derive(Deserialize)]
struct Report {
    meta: Vec<Field>,
    data: Vec<Vec<Value>>,
    rows: usize,
}

#[derive(Deserialize)]
struct Field {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

fn cell(value: Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(value) => Some(value),
        other => Some(other.to_string()),
    }
}

#[derive(Default)]
pub(super) struct Pool {
    idle: Mutex<Option<(Instant, Channel)>>,
    startup: tokio::sync::Mutex<()>,
}

struct Channel {
    authority: String,
    tls: bool,
    sender: http1::SendRequest<Full<Bytes>>,
    diagnostics: transport::Diagnostics,
    _driver: transport::AbortOnDrop,
}

impl Pool {
    fn take(&self, authority: &str, tls: bool) -> Option<Channel> {
        let (since, channel) = self.idle.lock().unwrap().take()?;
        (channel.authority == authority
            && channel.tls == tls
            && since.elapsed() < Duration::from_secs(8)
            && !channel.sender.is_closed())
        .then_some(channel)
    }
}

async fn connect(profile: &Profile, askpass: Option<&Askpass>) -> Result<Channel> {
    let (mut stream, diagnostics) = transport::open(profile, askpass).await?;
    if profile.tls() {
        let name =
            rustls::pki_types::ServerName::try_from(profile.host().to_owned()).map_err(text)?;
        stream = Box::new(
            tokio_rustls::TlsConnector::from(std::sync::Arc::new(tls_config()))
                .connect(name, stream)
                .await
                .map_err(|error| transport::with_diagnostics(profile, error, &diagnostics))?,
        );
    }
    let (sender, connection) = http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|error| transport::with_diagnostics(profile, error, &diagnostics))?;
    let task = tokio::spawn(connection);
    Ok(Channel {
        authority: transport::authority(profile.host(), profile.port()),
        tls: profile.tls(),
        sender,
        diagnostics,
        _driver: transport::AbortOnDrop(task.abort_handle()),
    })
}

pub(super) async fn run(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: &str,
    limit: usize,
    read_only: bool,
) -> Result<Rows> {
    request(profile, password, askpass, sql, limit, read_only, None).await
}

pub(super) async fn request(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: &str,
    limit: usize,
    read_only: bool,
    mut csv: Option<&mut super::export::Csv>,
) -> Result<Rows> {
    let pool = profile.master.as_ref().map(|master| &master.clickhouse);
    let authority = transport::authority(profile.host(), profile.port());
    let mut url = url::Url::parse(&format!("http://{authority}/")).map_err(text)?;
    {
        let mut parameters = url.query_pairs_mut();
        parameters
            .append_pair("database", profile.database())
            .append_pair(
                "default_format",
                if csv.is_some() {
                    "JSONCompactEachRowWithNames"
                } else {
                    "JSONCompact"
                },
            )
            .append_pair("max_execution_time", "45")
            .append_pair("cancel_http_readonly_queries_on_client_close", "1");
        if csv.is_none() {
            parameters
                // ClickHouse checks result limits between blocks. A default block
                // can exceed our entire response budget before the limit applies.
                .append_pair("max_block_size", &limit.saturating_add(1).to_string())
                .append_pair("max_result_rows", &limit.saturating_add(1).to_string())
                .append_pair("result_overflow_mode", "break")
                .append_pair("wait_end_of_query", "1");
        }
        if read_only {
            parameters.append_pair("readonly", "1");
        }
    }
    let mut cached = pool.and_then(|pool| pool.take(&authority, profile.tls()));
    let mut request = Request::post(format!("/?{}", url.query().unwrap_or_default()))
        .header(header::HOST, authority)
        .header(
            header::CONNECTION,
            if pool.is_some() {
                "keep-alive"
            } else {
                "close"
            },
        )
        .header("X-ClickHouse-User", profile.user())
        .header("X-ClickHouse-Key", password.unwrap_or_default())
        .body(Full::new(Bytes::copy_from_slice(sql.as_bytes())))
        .map_err(text)?;
    let (channel, response) = loop {
        let reused = cached.is_some();
        let mut channel = if let Some(channel) = cached.take() {
            channel
        } else {
            if let Some(pool) = pool {
                let _guard = pool.startup.lock().await;
                transport::prepare_clickhouse_master(profile, askpass).await?;
            }
            connect(profile, askpass).await?
        };
        match channel.sender.try_send_request(request).await {
            Ok(response) => break (channel, response),
            Err(mut error) => {
                // Retry a stale channel only when Hyper returns the unsent request.
                // A statement that reached the server must never be replayed.
                if reused {
                    if let Some(unsent) = error.take_message() {
                        request = unsent;
                        continue;
                    }
                }
                return Err(transport::with_diagnostics(
                    profile,
                    error.into_error(),
                    &channel.diagnostics,
                ));
            }
        }
    };
    let status = response.status();
    let mut body = response.into_body();
    let mut buffer = Vec::new();
    while let Some(frame) = body.frame().await {
        if let Ok(chunk) = frame
            .map_err(|error| transport::failure(profile, error))?
            .into_data()
        {
            if let Some(writer) = csv.as_mut().filter(|_| status.is_success()) {
                for part in chunk.split_inclusive(|c| *c == b'\n') {
                    buffer.extend_from_slice(part);
                    if part.ends_with(b"\n") {
                        let row: Vec<Value> = serde_json::from_slice(&buffer).map_err(text)?;
                        writer.row(row.into_iter().map(cell).collect())?;
                        buffer.clear();
                    }
                }
                continue;
            }
            if buffer.len() + chunk.len() > MAX_RESPONSE_BYTES {
                return Err("ClickHouse response exceeded the size limit".into());
            }
            buffer.extend_from_slice(&chunk);
        }
    }
    if !status.is_success() {
        return Err(short_cell(
            String::from_utf8_lossy(&buffer).trim().to_owned(),
        ));
    }
    if csv.is_some() && !buffer.is_empty() {
        return Err("Incomplete ClickHouse export".into());
    }
    // Only a fully consumed response can go back into the single idle slot.
    if let Some(pool) = pool {
        if !channel.sender.is_closed() {
            *pool.idle.lock().unwrap() = Some((Instant::now(), channel));
        }
    }
    if buffer.is_empty() {
        return Ok(Rows::default());
    }
    let report: Report = serde_json::from_slice(&buffer)
        .map_err(|error| format!("Expected ClickHouse JSONCompact results: {error}"))?;
    Ok(Rows {
        columns: report
            .meta
            .into_iter()
            .map(|column| Column {
                name: column.name,
                data_type: Some(column.kind),
            })
            .collect(),
        rows: report
            .data
            .into_iter()
            .take(limit)
            .map(|row| row.into_iter().map(cell).collect())
            .collect(),
        truncated: report.rows > limit,
        ..Rows::default()
    })
}
