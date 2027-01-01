use super::{text, tls_config, transport, Askpass, Column, Profile, Result, Rows, CANCELLED};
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
        db.message().to_owned()
    } else if let Some(cause) = error.source() {
        format!("{error}: {cause}")
    } else {
        error.to_string()
    }
}

async fn collect(client: &Client, sql: &str, limit: usize, read_only: bool) -> Result<Rows> {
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
            }
            SimpleQueryMessage::Row(row) => {
                if !result.accepts_row(limit) {
                    // Closing this single-use connection rolls back an unfinished RETURNING.
                    if read_only {
                        break;
                    }
                    continue;
                }
                result.push(
                    (0..row.len())
                        .map(|index| row.get(index).map(str::to_owned))
                        .collect(),
                );
            }
            SimpleQueryMessage::CommandComplete(count) => {
                if result.columns.is_empty() {
                    result.affected = Some(count);
                }
            }
            _ => {}
        }
    }
    Ok(result)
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
    let _driver_guard = transport::AbortOnDrop(driver.abort_handle());
    let collected = tokio::select! {
        result = collect(&client, sql, limit, read_only) => result,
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
    drop(client);
    collected.map_err(|error| {
        if closed && error != CANCELLED {
            transport::failure(profile, error)
        } else {
            error
        }
    })
}
