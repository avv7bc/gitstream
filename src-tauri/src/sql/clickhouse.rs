use super::{
    short_cell, text, tls_config, transport, Askpass, Column, Profile, Result, Rows, CANCELLED,
    MAX_RESPONSE_BYTES,
};
use http_body_util::{BodyExt, Full};
use hyper::{body::Bytes, client::conn::http1, header, Request};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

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
        Value::String(value) => Some(short_cell(value)),
        other => Some(short_cell(other.to_string())),
    }
}

pub async fn run(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: &str,
    limit: usize,
    read_only: bool,
    cancel: &CancellationToken,
) -> Result<Rows> {
    tokio::select! {
        _ = cancel.cancelled() => Err(CANCELLED.into()),
        result = send(profile, password, askpass, sql, limit, read_only) => result
    }
}

async fn send(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: &str,
    limit: usize,
    read_only: bool,
) -> Result<Rows> {
    let (mut stream, diagnostics) = transport::open(profile, askpass).await?;
    if profile.tls() {
        let name =
            rustls::pki_types::ServerName::try_from(profile.host().to_owned()).map_err(text)?;
        stream = Box::new(
            tokio_rustls::TlsConnector::from(std::sync::Arc::new(tls_config()))
                .connect(name, stream)
                .await
                .map_err(|error| transport::with_diagnostics(error, &diagnostics))?,
        );
    }
    let authority = transport::authority(profile.host(), profile.port());
    let mut url = url::Url::parse(&format!("http://{authority}/")).map_err(text)?;
    {
        let mut parameters = url.query_pairs_mut();
        parameters
            .append_pair("database", profile.database())
            .append_pair("default_format", "JSONCompact")
            .append_pair("max_execution_time", "45")
            .append_pair("cancel_http_readonly_queries_on_client_close", "1")
            // ClickHouse checks result limits between blocks. A default block
            // can exceed our entire response budget before the limit applies.
            .append_pair("max_block_size", &limit.saturating_add(1).to_string())
            .append_pair("max_result_rows", &limit.saturating_add(1).to_string())
            .append_pair("result_overflow_mode", "break")
            .append_pair("wait_end_of_query", "1");
        if read_only {
            parameters.append_pair("readonly", "1");
        }
    }
    let request = Request::post(format!("/?{}", url.query().unwrap_or_default()))
        .header(header::HOST, authority)
        .header(header::CONNECTION, "close")
        .header("X-ClickHouse-User", profile.user())
        .header("X-ClickHouse-Key", password.unwrap_or_default())
        .body(Full::new(Bytes::copy_from_slice(sql.as_bytes())))
        .map_err(text)?;
    let (mut sender, connection) = http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|error| transport::with_diagnostics(error, &diagnostics))?;
    let task = tokio::spawn(connection);
    let _guard = transport::AbortOnDrop(task.abort_handle());
    let response = sender
        .send_request(request)
        .await
        .map_err(|error| transport::with_diagnostics(error, &diagnostics))?;
    let status = response.status();
    let mut body = response.into_body();
    let mut buffer = Vec::new();
    while let Some(frame) = body.frame().await {
        if let Ok(chunk) = frame.map_err(text)?.into_data() {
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
