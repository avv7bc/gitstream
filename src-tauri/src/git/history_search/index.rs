use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::{delta::Delta, CommitInfo, Results, PAGE_SIZE};
use crate::git::graph_history::{fingerprint, LogStream};

type Result<T> = std::result::Result<T, String>;

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

type GraphSnapshot = (u64, Option<(PathBuf, String)>);

#[derive(Clone, Default)]
pub(super) struct SearchIndex {
    cache: Option<PathBuf>,
    graph: Arc<Mutex<GraphSnapshot>>,
    active: Arc<tokio::sync::Mutex<Option<Catalog>>>,
    repo: watch::Sender<PathBuf>,
    #[cfg(test)]
    counters: Arc<Mutex<(usize, usize)>>,
}

struct Catalog {
    path: PathBuf,
    db: Connection,
    cursor: Option<(String, usize, i64)>,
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

    pub fn warm(
        &self,
        id: u64,
        snapshot: Option<(PathBuf, String)>,
    ) -> impl std::future::Future<Output = ()> + Send + 'static {
        // Публикуем версию до ответа open_graph_history: поиск может стартовать
        // сразу после него, ещё до планирования фоновой работы.
        let mut graph = self.graph.lock().unwrap();
        let mut path = PathBuf::new();
        if id > graph.0 {
            if let Some((repo, _)) = &snapshot {
                path.clone_from(repo);
            }
            self.switch(&path);
            *graph = (id, snapshot);
        }
        let index = self.clone();
        let repo = self.repo.subscribe();
        async move {
            if !path.as_os_str().is_empty() {
                let mut active = index.active.clone().lock_owned().await;
                let _ = tokio::task::spawn_blocking(move || {
                    index.access(&mut active, &path, repo, None)
                })
                .await;
            }
        }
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
        let mut active = self.active.clone().lock_owned().await;
        tokio::task::spawn_blocking(move || {
            index.access(&mut active, &path, repo, Some((&needle, offset, latest)))
        })
        .await
        .map_err(error)?
    }

    fn access(
        &self,
        active: &mut Option<Catalog>,
        path: &Path,
        repo: watch::Receiver<PathBuf>,
        query: Option<(&str, usize, watch::Receiver<u64>)>,
    ) -> Result<Results> {
        if *repo.borrow() != path
            || repo.has_changed().unwrap_or(true)
            || query
                .as_ref()
                .is_some_and(|(_, _, latest)| latest.has_changed().unwrap_or(true))
        {
            return Ok(Results::default());
        }
        if active.as_ref().is_none_or(|c| c.path != path) {
            *active = Some(Catalog::open(path, self.cache.as_deref())?);
        }
        let catalog = active.as_mut().unwrap();
        let continuing = query.as_ref().is_some_and(|(needle, offset, _)| {
            *offset > 0
                && catalog
                    .cursor
                    .as_ref()
                    .is_some_and(|c| c.0 == *needle && c.1 == *offset)
        });
        if !continuing {
            let cached = self
                .graph
                .lock()
                .map_err(error)?
                .1
                .as_ref()
                .filter(|(p, _)| p == path)
                .map(|(_, key)| key.clone());
            let key = match cached {
                Some(key) => key,
                None => fingerprint(path)?,
            };
            let _stats = catalog.sync(&key, &repo)?;
            #[cfg(test)]
            {
                let mut counts = self.counters.lock().unwrap();
                counts.0 += _stats.0;
                counts.1 += _stats.1;
            }
        }
        let Some((needle, offset, latest)) = query else {
            return Ok(Results::default());
        };
        if latest.has_changed().unwrap_or(true) {
            return Ok(Results::default());
        }
        catalog
            .db
            .progress_handler(2000, Some(move || latest.has_changed().unwrap_or(true)));
        let result = catalog.results(needle, offset);
        catalog.db.progress_handler(0, None::<fn() -> bool>);
        result
    }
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
            PRAGMA cache_size=-32768;
            CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(
                body, tokenize='trigram case_sensitive 1'
            );
            DROP TABLE IF EXISTS positions;
        ").map_err(error)?;
        Ok(Self {
            path: path.into(),
            db,
            cursor: None,
        })
    }

    fn sync(&mut self, key: &str, repo: &watch::Receiver<PathBuf>) -> Result<(usize, usize)> {
        let previous: Option<Vec<u8>> = self
            .db
            .query_row("SELECT signature FROM snapshot", [], |r| r.get(0))
            .optional()
            .map_err(error)?;
        if previous.as_deref() == Some(key.as_bytes()) {
            return Ok((0, 0));
        }
        let delta = previous
            .as_deref()
            .and_then(|v| std::str::from_utf8(v).ok())
            .and_then(|old| Delta::between(old, key));
        let changed = if let Some(delta) = delta {
            match self.apply(key, repo, Some(delta)) {
                Ok(n) => (0, n),
                // После GC предыдущая вершина может отсутствовать в Git.
                Err(_)
                    if !repo.has_changed().unwrap_or(true) && fingerprint(&self.path)? == key =>
                {
                    (1, self.apply(key, repo, None)?)
                }
                Err(err) => return Err(err),
            }
        } else {
            (1, self.apply(key, repo, None)?)
        };
        self.cursor = None;
        Ok(changed)
    }

    fn apply(
        &mut self,
        key: &str,
        repo: &watch::Receiver<PathBuf>,
        delta: Option<Delta>,
    ) -> Result<usize> {
        let tx = self.db.transaction().map_err(error)?;
        let mut changed = 0;
        // rowid задаёт топологический порядок FTS. Новые потомки идут перед
        // старыми родителями, поэтому сдвигать весь каталог не требуется.
        const ORIGIN: i64 = 1 << 42;
        let mut next = ORIGIN;
        let mut streams = vec![];
        if let Some(d) = delta {
            next = tx
                .query_row("SELECT coalesce(min(id), ?1) FROM docs", [ORIGIN], |r| {
                    r.get(0)
                })
                .map_err(error)?;
            if !d.removed.is_empty() {
                streams.push((
                    Action::Remove,
                    LogStream::revisions(&self.path, &[], &d.removed)?,
                ));
            }
            if !d.added.is_empty() {
                streams.push((
                    Action::Prepend,
                    LogStream::revisions(&self.path, &["--topo-order", "--reverse"], &d.added)?,
                ));
            }
            if !d.labels.is_empty() {
                streams.push((
                    Action::Labels,
                    LogStream::revisions(&self.path, &["--no-walk=unsorted"], &d.labels)?,
                ));
            }
        } else {
            tx.execute_batch("DELETE FROM terms; DELETE FROM docs;")
                .map_err(error)?;
            streams.push((Action::Initial, LogStream::search(&self.path)?));
        }
        {
            let mut save = tx
                .prepare("INSERT INTO docs(id,oid,data) VALUES (?1,?2,?3)")
                .map_err(error)?;
            let mut insert = tx
                .prepare("INSERT INTO terms(rowid,body) VALUES (?1,?2)")
                .map_err(error)?;
            let mut remove = tx
                .prepare("DELETE FROM terms WHERE rowid=?")
                .map_err(error)?;
            let mut delete = tx
                .prepare("DELETE FROM docs WHERE oid=? RETURNING id")
                .map_err(error)?;
            let mut update = tx
                .prepare("UPDATE docs SET data=?2 WHERE oid=?1 AND data<>?2 RETURNING id")
                .map_err(error)?;
            for (action, mut log) in streams {
                while let Some(commit) = log.next()? {
                    if repo.has_changed().unwrap_or(true) {
                        return Err("Repository changed".into());
                    }
                    if matches!(action, Action::Remove) {
                        let id: i64 = delete
                            .query_row([&commit.oid], |r| r.get(0))
                            .map_err(error)?;
                        remove.execute([id]).map_err(error)?;
                        continue;
                    }
                    let data = serde_json::to_vec(&commit).map_err(error)?;
                    let id = match action {
                        Action::Labels => {
                            let Some(id) = update
                                .query_row(params![commit.oid, data], |r| r.get::<_, i64>(0))
                                .optional()
                                .map_err(error)?
                            else {
                                continue;
                            };
                            remove.execute([id]).map_err(error)?;
                            id
                        }
                        Action::Initial | Action::Prepend => {
                            next += if matches!(action, Action::Initial) {
                                1
                            } else {
                                -1
                            };
                            save.execute(params![next, commit.oid, data])
                                .map_err(error)?;
                            next
                        }
                        Action::Remove => unreachable!(),
                    };
                    insert
                        .execute(params![id, searchable(&commit)])
                        .map_err(error)?;
                    changed += 1;
                }
                log.finish()?;
            }
        }
        if repo.has_changed().unwrap_or(true) || fingerprint(&self.path)? != key {
            return Err("History changed during indexing".into());
        }
        tx.execute("DELETE FROM snapshot", []).map_err(error)?;
        tx.execute("INSERT INTO snapshot VALUES (?)", [key.as_bytes()])
            .map_err(error)?;
        tx.commit().map_err(error)?;
        Ok(changed)
    }

    fn results(&mut self, needle: &str, offset: usize) -> Result<Results> {
        let (after, skip) = self
            .cursor
            .as_ref()
            .filter(|(q, n, _)| q == needle && *n == offset)
            .map_or((0, offset), |(_, _, row)| (*row, 0));
        let (condition, param) = if needle.chars().take(3).count() == 3 {
            (
                "terms MATCH ?1",
                format!("\"{}\"", needle.replace('"', "\"\"")),
            )
        } else {
            ("instr(terms.body, ?1)>0", needle.to_owned())
        };
        // CROSS JOIN оставляет FTS ведущей таблицей, чтобы LIMIT остановил чтение.
        let mut stmt = self
            .db
            .prepare(&format!(
                "SELECT terms.rowid, d.data
            FROM terms CROSS JOIN docs d ON d.id=terms.rowid
            WHERE {condition} AND terms.rowid>?2 ORDER BY terms.rowid LIMIT ?3 OFFSET ?4"
            ))
            .map_err(error)?;
        let mut rows = stmt
            .query(params![param, after, PAGE_SIZE + 1, skip])
            .map_err(error)?;
        let mut result = Results::default();
        let mut last = after;
        while let Some(row) = rows.next().map_err(error)? {
            if result.commits.len() == PAGE_SIZE {
                result.next_offset = Some(offset + PAGE_SIZE);
                self.cursor = Some((needle.to_owned(), offset + PAGE_SIZE, last));
                break;
            }
            last = row.get(0).map_err(error)?;
            let data: Vec<u8> = row.get(1).map_err(error)?;
            result
                .commits
                .push(serde_json::from_slice(&data).map_err(error)?);
        }
        Ok(result)
    }
}

enum Action {
    Initial,
    Prepend,
    Remove,
    Labels,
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
