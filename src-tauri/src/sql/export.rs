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
    delimiter: char,
    encoding: &'static encoding_rs::Encoding,
    count: u64,
    path: PathBuf,
}

impl Csv {
    fn new(
        path: PathBuf,
        marker: String,
        delimiter: Option<char>,
        encoding: Option<&str>,
    ) -> Result<Self> {
        let delimiter = delimiter.unwrap_or(',');
        if !matches!(delimiter, ',' | ';' | '\t') {
            return Err("Invalid CSV delimiter".into());
        }
        let encoding = match encoding.unwrap_or("utf-8") {
            "utf-8" => encoding_rs::UTF_8,
            "windows-1251" => encoding_rs::WINDOWS_1251,
            "windows-1252" => encoding_rs::WINDOWS_1252,
            _ => return Err("Unsupported CSV export encoding".into()),
        };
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
            delimiter,
            encoding,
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
        let mut record = String::new();
        if self.count > 0 {
            record.push_str("\r\n");
        }
        for (i, value) in values.iter().enumerate() {
            if i > 0 {
                record.push(self.delimiter);
            }
            match value {
                Some(text) => {
                    record.push('"');
                    record.push_str(&text.replace('"', "\"\""));
                    record.push('"');
                }
                None => record.push_str(&self.marker),
            }
        }
        let (bytes, _, unrepresentable) = self.encoding.encode(&record);
        if unrepresentable {
            return Err("CSV contains values outside the selected encoding".into());
        }
        self.writer.write_all(&bytes).map_err(text)?;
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

#[cfg(test)]
pub(super) async fn run(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: String,
    path: PathBuf,
    marker: String,
    cancel: &CancellationToken,
) -> Result<Rows> {
    run_with_options(
        profile, password, askpass, sql, path, marker, None, None, cancel,
    )
    .await
}

pub(super) async fn run_with_options(
    profile: &Profile,
    password: Option<&str>,
    askpass: Option<&Askpass>,
    sql: String,
    path: PathBuf,
    marker: String,
    delimiter: Option<char>,
    encoding: Option<&str>,
    cancel: &CancellationToken,
) -> Result<Rows> {
    let mut csv = Csv::new(path, marker, delimiter, encoding)?;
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
