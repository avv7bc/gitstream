use super::{
    clickhouse, postgres, sqlite, text, Askpass, Column, Engine, Profile, Result, Rows, CANCELLED,
};
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use tempfile::NamedTempFile;
use tokio_util::sync::CancellationToken;

pub(super) struct Csv {
    writer: BufWriter<NamedTempFile>,
    marker: String,
    count: u64,
    path: PathBuf,
}

impl Csv {
    fn new(path: PathBuf, marker: String) -> Result<Self> {
        if !matches!(marker.as_str(), "\\N" | "NULL")
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
        {
            return Err("Invalid CSV path or NULL marker".into());
        }
        let file =
            NamedTempFile::new_in(path.parent().ok_or("Missing directory")?).map_err(text)?;
        Ok(Self {
            writer: BufWriter::new(file),
            marker,
            path,
            count: 0,
        })
    }

    pub fn header(&mut self, columns: &[Column]) -> Result<()> {
        self.row(
            columns
                .iter()
                .map(|column| Some(column.name.clone()))
                .collect(),
        )
    }

    pub fn row(&mut self, values: Vec<Option<String>>) -> Result<()> {
        if self.count > 0 {
            self.writer.write_all(b"\r\n").map_err(text)?;
        }
        for (i, value) in values.iter().enumerate() {
            if i > 0 {
                self.writer.write_all(b",").map_err(text)?;
            }
            match value {
                Some(s) => write!(self.writer, "\"{}\"", s.replace('"', "\"\"")),
                None => self.writer.write_all(self.marker.as_bytes()),
            }
            .map_err(text)?;
        }
        self.count += 1;
        Ok(())
    }

    fn finish(self) -> Result<Rows> {
        if self.count == 0 {
            return Err("Expected a query result".into());
        }
        let file = self.writer.into_inner().map_err(text)?;
        file.persist(self.path).map_err(text)?;
        Ok(Rows {
            affected: Some(self.count - 1),
            ..Rows::default()
        })
    }
}

pub(super) async fn run(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: String,
    path: PathBuf,
    marker: String,
    cancel: &CancellationToken,
) -> Result<Rows> {
    let mut csv = Csv::new(path, marker)?;
    let sql = sql.trim().trim_end_matches(';');
    if sql.is_empty() || sql.len() > 1024 * 1024 {
        return Err("Invalid export SQL".into());
    }
    // A subquery plus a separate read-only connection prevents replay of DML RETURNING.
    let query = format!("SELECT * FROM (\n{sql}\n) AS export_rows");
    match profile.engine {
        Engine::Postgres => {
            let session = postgres::connect(profile, password, askpass, cancel).await?;
            session.collect(&query, 0, true, Some(&mut csv)).await?;
        }
        Engine::Sqlite => {
            let mut session = sqlite::Session::new(profile, askpass, sqlite::OpenMode::ReadOnly)?;
            session.query(&query, cancel, Some(&mut csv)).await?;
        }
        Engine::Clickhouse => {
            clickhouse::request(profile, password, askpass, &query, 0, true, Some(&mut csv))
                .await?;
        }
    }
    if cancel.is_cancelled() {
        return Err(CANCELLED.into());
    }
    csv.finish()
}
