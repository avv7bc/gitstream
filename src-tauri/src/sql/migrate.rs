use super::{backup::ident, quoted, sqlite, Askpass, Engine, Profile, Result, Rows, CANCELLED};
use tokio_util::sync::CancellationToken;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Migration {
    table: String,
    definition: String,
    original: String,
    columns: Vec<String>,
}

impl Migration {
    pub async fn run(
        self,
        profile: &Profile,
        askpass: Option<&Askpass>,
        cancel: &CancellationToken,
    ) -> Result<Rows> {
        if profile.engine != Engine::Sqlite
            || profile.read_only
            || self.table.is_empty()
            || self.table.starts_with("sqlite_")
            || self.columns.is_empty()
            || self.definition.len() > 1024 * 1024
        {
            return Err("Invalid SQLite table migration".into());
        }
        let mut connection = sqlite::Session::new(profile, askpass, sqlite::OpenMode::ReadWrite)?;
        let query = |statement: String| (statement, cancel);
        macro_rules! query {
            ($sql:expr) => {
                if cancel.is_cancelled() {
                    return Err(CANCELLED.into());
                } else {
                    let (sql, token) = query($sql);
                    connection.query(&sql, token, None).await?
                }
            };
        }
        query!("PRAGMA foreign_keys=OFF".into());
        query!("BEGIN IMMEDIATE".into());
        let name = ident(&self.table);
        let value = quoted(&self.table);
        let definition = query!(format!(
            "SELECT sql FROM sqlite_schema WHERE type='table' AND name={value}"
        ));
        if definition.rows.first().and_then(|row| row[0].as_deref()) != Some(self.original.as_str())
        {
            return Err("Table definition changed since preview".into());
        }
        let objects=query!(format!("SELECT sql FROM sqlite_schema WHERE tbl_name={value} AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name"));
        let views = query!("SELECT name FROM sqlite_schema WHERE type='view'".into());
        if objects.truncated || views.truncated {
            return Err("Schema exceeds migration inspection limit".into());
        }
        let has_sequence =
            !query!("SELECT name FROM sqlite_schema WHERE name='sqlite_sequence'".into())
                .rows
                .is_empty();
        let seq = if has_sequence {
            query!(format!(
                "SELECT seq FROM sqlite_sequence WHERE name={value}"
            ))
            .rows
            .first()
            .and_then(|row| row[0].as_deref())
            .and_then(|v| v.parse::<i64>().ok())
        } else {
            None
        };
        let suffix = tempfile::Builder::new()
            .prefix("_gitstream_")
            .rand_bytes(18)
            .tempfile()
            .map_err(super::text)?;
        let temp = ident(
            suffix
                .path()
                .file_name()
                .and_then(|f| f.to_str())
                .ok_or("Invalid temporary table name")?,
        );
        query!(format!("CREATE TABLE main.{temp} {}", self.definition));
        let columns = self
            .columns
            .iter()
            .map(|name| ident(name))
            .collect::<Vec<_>>()
            .join(", ");
        let copied = query!(format!(
            "INSERT INTO main.{temp} ({columns}) SELECT {columns} FROM main.{name}"
        ))
        .affected;
        let old = query!(format!("SELECT count(*) FROM main.{name}")).rows[0][0]
            .as_deref()
            .and_then(|s| s.parse::<u64>().ok());
        if copied != old {
            return Err("Row count changed during SQLite migration".into());
        }
        query!(format!("DROP TABLE main.{name}"));
        query!("PRAGMA legacy_alter_table=ON".into());
        query!(format!("ALTER TABLE main.{temp} RENAME TO {name}"));
        for row in objects.rows {
            if let Some(sql) = row[0].clone() {
                query!(sql);
            }
        }
        if let Some(seq) = seq {
            query!(format!(
                "UPDATE sqlite_sequence SET seq=max(seq,{seq}) WHERE name={value}"
            ));
        }
        for row in views.rows {
            if let Some(view) = &row[0] {
                query!(format!("SELECT * FROM main.{} LIMIT 0", ident(view)));
            }
        }
        if !query!("PRAGMA foreign_key_check".into()).rows.is_empty() {
            return Err("Foreign key violations. SQLite migration rolled back.".into());
        }
        query!("COMMIT".into());
        Ok(Rows {
            affected: copied,
            ..Rows::default()
        })
    }
}
