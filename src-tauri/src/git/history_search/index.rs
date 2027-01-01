use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::{CommitInfo, Results, PAGE_SIZE};
use crate::git::graph_history::{fingerprint, LogStream};

type Result<T> = std::result::Result<T, String>;

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Default)]
pub(super) struct SearchIndex {
    cache: Option<PathBuf>,
    active: Arc<Mutex<Option<Catalog>>>,
    repo: watch::Sender<PathBuf>,
    #[cfg(test)]
    counters: Arc<Mutex<(usize, usize)>>,
}

struct Catalog {
    path: PathBuf,
    db: Connection,
    query: Option<String>,
}

impl SearchIndex {
    pub fn new(cache: Option<PathBuf>) -> Self {
        Self {
            cache,
            ..Self::default()
        }
    }

    #[cfg(test)]
    pub fn stats(&self) -> (usize, usize) {
        *self.counters.lock().unwrap()
    }

    pub fn switch(&self, path: &Path) {
        self.repo.send_if_modified(|previous| {
            if previous == path {
                return false;
            }
            *previous = path.into();
            true
        });
    }

    pub async fn page(
        &self,
        path: &Path,
        query: &str,
        offset: usize,
        latest: watch::Receiver<u64>,
    ) -> Result<Results> {
        let index = self.clone();
        let path = path.to_owned();
        let needle = query.to_lowercase();
        let repo = self.repo.subscribe();
        tokio::task::spawn_blocking(move || {
            let mut active = index.active.lock().map_err(error)?;
            if latest.has_changed().unwrap_or(true) || repo.has_changed().unwrap_or(true) {
                return Ok(Results::default());
            }
            if active.as_ref().is_none_or(|c| c.path != path) {
                *active = Some(Catalog::open(&path, index.cache.as_deref())?);
            }
            let catalog = active.as_mut().unwrap();
            if offset > 0 && catalog.query.as_deref() == Some(&needle) {
                return catalog.results(&needle, offset);
            }
            let key = signature(&path)?;
            if !catalog.current(&key)? {
                // Новая строка поиска использует тот же обход. Смена репозитория отменяет его.
                let _changed = catalog.rebuild(&key, &repo)?;
                #[cfg(test)]
                {
                    let mut counts = index.counters.lock().unwrap();
                    counts.0 += 1;
                    counts.1 += _changed;
                }
            }
            if latest.has_changed().unwrap_or(true) {
                return Ok(Results::default());
            }
            catalog
                .db
                .progress_handler(2000, Some(move || latest.has_changed().unwrap_or(true)));
            let result = catalog.results(&needle, offset);
            catalog.db.progress_handler(0, None::<fn() -> bool>);
            result
        })
        .await
        .map_err(error)?
    }
}

fn signature(path: &Path) -> Result<Vec<u8>> {
    Ok(Sha256::digest(fingerprint(path)?.as_bytes()).to_vec())
}

fn database(cache: &Path, path: &Path) -> Result<Connection> {
    let dir = cache.join("history-v1");
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(&dir).map_err(error)?;
    let key = Sha256::digest(path.as_os_str().as_encoded_bytes());
    Connection::open(dir.join(format!("{key:x}.sqlite3"))).map_err(error)
}

impl Catalog {
    fn open(path: &Path, cache: Option<&Path>) -> Result<Self> {
        if let Some(dir) = cache {
            match database(dir, path).and_then(|db| Self::initialize(path, db)) {
                Ok(catalog) => return Ok(catalog),
                Err(err) => eprintln!("Using temporary history index: {err}"),
            }
        }
        Self::initialize(path, Connection::open("").map_err(error)?)
    }

    fn initialize(path: &Path, db: Connection) -> Result<Self> {
        db.execute_batch("
            CREATE TABLE IF NOT EXISTS snapshot (signature BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS docs (id INTEGER PRIMARY KEY, oid TEXT NOT NULL UNIQUE, data BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS positions (seq INTEGER PRIMARY KEY, doc INTEGER NOT NULL UNIQUE);
            CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(
                body, tokenize='trigram case_sensitive 1'
            );
            CREATE TEMP TABLE hits (rank INTEGER PRIMARY KEY, doc INTEGER NOT NULL);
        ").map_err(error)?;
        Ok(Self {
            path: path.into(),
            db,
            query: None,
        })
    }

    fn current(&self, key: &[u8]) -> Result<bool> {
        self.db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM snapshot WHERE signature = ?)",
                [key],
                |r| r.get(0),
            )
            .map_err(error)
    }

    fn rebuild(&mut self, key: &[u8], repo: &watch::Receiver<PathBuf>) -> Result<usize> {
        let mut log = LogStream::search(&self.path)?;
        let tx = self.db.transaction().map_err(error)?;
        tx.execute_batch("DELETE FROM positions; DELETE FROM snapshot;")
            .map_err(error)?;
        let mut changed = 0;
        {
            // Позиция коммита меняется после fetch. Его текст чаще всего не меняется.
            let mut find = tx
                .prepare("SELECT id, data = ?2 FROM docs WHERE oid = ?1")
                .map_err(error)?;
            let mut save = tx
                .prepare(
                    "INSERT INTO docs(oid, data) VALUES (?1, ?2)
                ON CONFLICT(oid) DO UPDATE SET data=excluded.data RETURNING id",
                )
                .map_err(error)?;
            let mut remove = tx
                .prepare("DELETE FROM terms WHERE rowid=?")
                .map_err(error)?;
            let mut insert = tx
                .prepare("INSERT INTO terms(rowid, body) VALUES (?1, ?2)")
                .map_err(error)?;
            let mut place = tx
                .prepare("INSERT INTO positions(doc) VALUES (?)")
                .map_err(error)?;
            while let Some(commit) = log.next()? {
                if repo.has_changed().unwrap_or(true) {
                    return Err("Repository changed".into());
                }
                let data = serde_json::to_vec(&commit).map_err(error)?;
                let existing: Option<(i64, bool)> = find
                    .query_row(params![commit.oid, data], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional()
                    .map_err(error)?;
                let id = match existing {
                    Some((id, true)) => id,
                    _ => {
                        let id: i64 = save
                            .query_row(params![commit.oid, data], |r| r.get(0))
                            .map_err(error)?;
                        if existing.is_some() {
                            remove.execute([id]).map_err(error)?;
                        }
                        insert
                            .execute(params![id, searchable(&commit)])
                            .map_err(error)?;
                        changed += 1;
                        id
                    }
                };
                place.execute([id]).map_err(error)?;
            }
        }
        log.finish()?;
        if repo.has_changed().unwrap_or(true) || signature(&self.path)? != key {
            return Err("History changed during indexing".into());
        }
        tx.execute_batch("
            DELETE FROM terms WHERE rowid IN (SELECT id FROM docs WHERE id NOT IN (SELECT doc FROM positions));
            DELETE FROM docs WHERE id NOT IN (SELECT doc FROM positions);
            DELETE FROM hits;
        ").map_err(error)?;
        tx.execute("INSERT INTO snapshot VALUES (?)", [key])
            .map_err(error)?;
        tx.commit().map_err(error)?;
        self.query = None;
        Ok(changed)
    }

    fn results(&mut self, needle: &str, offset: usize) -> Result<Results> {
        if self.query.as_deref() != Some(needle) {
            // MATCH понимает собственный язык запросов. Здесь нужна буквальная подстрока.
            let (condition, param) = if needle.chars().take(3).count() == 3 {
                (
                    "terms MATCH ?1",
                    format!("\"{}\"", needle.replace('"', "\"\"")),
                )
            } else {
                ("instr(terms.body, ?1) > 0", needle.to_owned())
            };
            let tx = self.db.transaction().map_err(error)?;
            tx.execute("DELETE FROM hits", []).map_err(error)?;
            tx.execute(
                &format!(
                    "INSERT INTO hits(doc)
                SELECT p.doc FROM terms JOIN positions p ON p.doc=terms.rowid
                WHERE {condition} ORDER BY p.seq"
                ),
                [param],
            )
            .map_err(error)?;
            tx.commit().map_err(error)?;
            self.query = Some(needle.to_owned());
        }
        let mut stmt = self
            .db
            .prepare(
                "SELECT d.data FROM hits h JOIN docs d ON d.id=h.doc
            WHERE h.rank > ?1 ORDER BY h.rank LIMIT ?2",
            )
            .map_err(error)?;
        let mut rows = stmt.query(params![offset, PAGE_SIZE + 1]).map_err(error)?;
        let mut result = Results::default();
        while let Some(row) = rows.next().map_err(error)? {
            if result.commits.len() == PAGE_SIZE {
                result.next_offset = Some(offset + PAGE_SIZE);
                break;
            }
            let data: Vec<u8> = row.get(0).map_err(error)?;
            result
                .commits
                .push(serde_json::from_slice(&data).map_err(error)?);
        }
        Ok(result)
    }
}

fn searchable(commit: &CommitInfo) -> String {
    [
        &commit.message,
        &commit.author,
        &commit.author_email,
        &commit.oid,
        &commit.date,
    ]
    .into_iter()
    .chain(commit.refs.iter().map(|r| &r.name))
    .map(|s| s.to_lowercase())
    .collect::<Vec<_>>()
    .join("\u{1f}")
}
