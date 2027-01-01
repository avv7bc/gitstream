use super::{postgres, sqlite, ConnectionParams, Engine, Result, Rows, CANCELLED, MAX_ROWS};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

enum Connection {
    Pg(postgres::Session),
    Lite(sqlite::Session),
}

type Slot = Arc<tokio::sync::Mutex<Option<Connection>>>;

#[derive(Default, Clone)]
pub(super) struct Sessions(Arc<Mutex<HashMap<(String, String), Slot>>>);

impl Sessions {
    pub fn close(&self, source: &str, tab: Option<&str>) {
        self.0
            .lock()
            .unwrap()
            .retain(|(id, key), _| id != source || tab.is_some_and(|t| t != key));
    }

    pub async fn run(
        &self,
        params: ConnectionParams<'_>,
        tab: String,
        open: bool,
        sql: String,
        cancel: CancellationToken,
    ) -> Result<Rows> {
        let ConnectionParams {
            profile,
            password,
            askpass,
        } = params;
        if profile.read_only
            || profile.engine == Engine::Clickhouse
            || sql.trim().is_empty()
            || sql.len() > 1024 * 1024
        {
            return Err("Invalid SQL session request".into());
        }
        let key = (profile.id.clone(), tab);
        let slot = {
            let mut sessions = self.0.lock().unwrap();
            if open {
                if sessions.contains_key(&key) {
                    return Err("SQL session already open".into());
                }
                sessions.insert(key.clone(), Slot::default());
            }
            sessions.get(&key).cloned().ok_or("SQL session closed")?
        };
        let mut connection = slot.try_lock().map_err(|_| "SQL session busy")?;
        let operation = async {
            if open {
                *connection = Some(match profile.engine {
                    Engine::Postgres => Connection::Pg(
                        postgres::connect(profile, password, askpass, &cancel).await?,
                    ),
                    Engine::Sqlite => Connection::Lite(sqlite::Session::new(
                        profile,
                        askpass,
                        sqlite::OpenMode::ReadWrite,
                    )?),
                    Engine::Clickhouse => unreachable!(),
                });
            }
            match connection.as_mut().ok_or("SQL session closed")? {
                Connection::Pg(pg) => pg.collect(&sql, MAX_ROWS, false, None).await,
                Connection::Lite(lite) => lite.query(&sql, &cancel, None).await,
            }
        };
        let result = tokio::select! {
            _ = cancel.cancelled() => Err(CANCELLED.into()),
            result = tokio::time::timeout(super::QUERY_TIMEOUT,operation) => match result {
                Ok(rows) => rows,
                Err(_) => { cancel.cancel(); Err("SQL operation timed out".into()) }
            }
        };
        // Never create a fresh autocommit connection for a lost transaction.
        if cancel.is_cancelled() || connection.is_none() {
            self.0.lock().unwrap().remove(&key);
        }
        result
    }
}
