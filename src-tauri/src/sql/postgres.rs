use super::{
    text, tls_config, transport, Askpass, Column, ConnectionParams, Profile, Result, Rows,
    CANCELLED,
};
use futures_util::TryStreamExt;
use std::time::Duration;
use tokio_postgres::config::SslMode;
use tokio_postgres::tls::MakeTlsConnect;
use tokio_postgres::{Client, Config, SimpleQueryMessage};
use tokio_postgres_rustls::MakeRustlsConnect;
use tokio_util::sync::CancellationToken;

fn postgres_error(error: tokio_postgres::Error) -> String {
    use std::error::Error;
    if let Some(db) = error.as_db_error() {
        if let Some(tokio_postgres::error::ErrorPosition::Original(position)) = db.position() {
            format!("{} [SQL position {position}]", db.message())
        } else {
            db.message().to_owned()
        }
    } else if let Some(cause) = error.source() {
        format!("{error}: {cause}")
    } else {
        error.to_string()
    }
}

pub(super) struct Session {
    client: Client,
    _driver: transport::AbortOnDrop,
}

impl Session {
    pub(super) async fn collect(
        &self,
        sql: &str,
        limit: usize,
        read_only: bool,
        mut csv: Option<&mut super::export::Csv>,
    ) -> Result<Rows> {
        let client = &self.client;
        if read_only {
            client
                .batch_execute("BEGIN READ ONLY")
                .await
                .map_err(postgres_error)?;
        }
        // Parse in the extended protocol to reject multiple commands. The simple protocol supplies
        // PostgreSQL's native text representation even for extension types and custom enums.
        let statement = client.prepare(sql).await.map_err(postgres_error)?;
        let mut result = Rows::default();
        let stream = client.simple_query_raw(sql).await.map_err(postgres_error)?;
        let mut stream = std::pin::pin!(stream);
        while let Some(message) = stream.try_next().await.map_err(postgres_error)? {
            match message {
                SimpleQueryMessage::RowDescription(columns) => {
                    result.columns = columns
                        .iter()
                        .enumerate()
                        .map(|(index, column)| Column {
                            name: column.name().to_owned(),
                            data_type: statement
                                .columns()
                                .get(index)
                                .map(|column| column.type_().name().into()),
                        })
                        .collect();
                    if let Some(writer) = &mut csv {
                        writer.header(&result.columns)?;
                    }
                }
                SimpleQueryMessage::Row(row) => {
                    if csv.is_none() && !result.accepts_row(limit) {
                        // Closing this single-use connection rolls back an unfinished RETURNING.
                        if read_only {
                            break;
                        }
                        continue;
                    }
                    let values = (0..row.len())
                        .map(|index| row.get(index).map(str::to_owned))
                        .collect();
                    if let Some(writer) = &mut csv {
                        writer.row(values)?;
                    } else {
                        result.push(values);
                    }
                }
                SimpleQueryMessage::CommandComplete(count) if result.columns.is_empty() => {
                    result.affected = Some(count);
                }
                _ => {}
            }
        }
        Ok(result)
    }
}
pub(super) async fn connect(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    cancel: &CancellationToken,
) -> Result<Session> {
    let (stream, diagnostics) = transport::connect(profile, askpass, cancel).await?;
    let mut config = Config::new();
    config
        .user(profile.user())
        .dbname(profile.database())
        .application_name("GitStream")
        .options("-c statement_timeout=45000")
        .ssl_mode(if profile.tls() {
            SslMode::Require
        } else {
            SslMode::Disable
        });
    if let Some(password) = password {
        config.password(password);
    }
    let connector = || {
        let mut tls = MakeRustlsConnect::new(tls_config());
        <MakeRustlsConnect as MakeTlsConnect<transport::StreamBox>>::make_tls_connect(
            &mut tls,
            profile.host(),
        )
        .map_err(text)
    };
    let connect = async {
        let connected = if profile.tls() {
            config
                .connect_raw(stream, connector()?)
                .await
                .map(|(client, connection)| (client, tokio::spawn(connection)))
        } else {
            config
                .connect_raw(stream, tokio_postgres::NoTls)
                .await
                .map(|(client, connection)| (client, tokio::spawn(connection)))
        };
        connected.map_err(|error| {
            if error.as_db_error().is_some() {
                postgres_error(error)
            } else {
                transport::with_diagnostics(profile, postgres_error(error), &diagnostics)
            }
        })
    };
    let (client, driver) = tokio::select! {
        _ = cancel.cancelled() => return Err(CANCELLED.into()),
        connected = connect => connected?
    };
    let session = Session {
        client,
        _driver: transport::AbortOnDrop(driver.abort_handle()),
    };
    if let Some(schema) = &profile.namespace {
        // search_path parses a list, so a bound parameter still needs identifier quoting.
        let search_path = format!("\"{}\"", schema.replace('"', "\"\""));
        let arguments: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[&search_path];
        tokio::select! {
            _ = cancel.cancelled() => return Err(CANCELLED.into()),
            result = session.client.query_one(
                "SELECT pg_catalog.set_config('search_path', $1, false)", arguments,
            ) => { result.map_err(postgres_error)?; }
        }
    }
    Ok(session)
}
pub async fn run(
    params: ConnectionParams<'_>,
    sql: &str,
    limit: usize,
    read_only: bool,
    qualify_names: bool,
    cancel: &CancellationToken,
) -> Result<Rows> {
    let ConnectionParams {
        profile,
        password,
        askpass,
    } = params;
    let session = connect(profile, password, askpass, cancel).await?;
    let client = &session.client;
    if qualify_names {
        client
            .batch_execute("SET search_path TO pg_catalog")
            .await
            .map_err(postgres_error)?;
    }
    let connector = || {
        let mut tls = MakeRustlsConnect::new(tls_config());
        <MakeRustlsConnect as MakeTlsConnect<transport::StreamBox>>::make_tls_connect(
            &mut tls,
            profile.host(),
        )
        .map_err(text)
    };
    let collected = tokio::select! {
        result = session.collect(sql, limit, read_only,None) => result,
        _ = cancel.cancelled() => {
            let _ = tokio::time::timeout(Duration::from_secs(3), async {
                let (stream, _) = transport::open(profile, askpass).await?;
                let token = client.cancel_token();
                if profile.tls() {
                    token.cancel_query_raw(stream, connector()?).await
                } else {
                    token.cancel_query_raw(stream, tokio_postgres::NoTls).await
                }.map_err(postgres_error)
            }).await;
            Err(CANCELLED.into())
        }
    };
    let closed = client.is_closed();
    collected.map_err(|error| {
        if closed && error != CANCELLED {
            transport::failure(profile, error)
        } else {
            error
        }
    })
}
