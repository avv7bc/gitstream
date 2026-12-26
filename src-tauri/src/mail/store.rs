//! SQLite хранит кэш IMAP и локальную очередь ещё не отправленных писем.
#[path = "workflow.rs"]
mod workflow;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::parse::{self, Meta};
use super::types::{Body, Changes, Folder, MailError, Message, Res};

pub struct Store {
    db: Connection,
    pub cache_limit: i64,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS folders(
  account TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, pos INTEGER NOT NULL,
  uid_validity INTEGER, synced_at INTEGER, PRIMARY KEY(account, path));
CREATE TABLE IF NOT EXISTS messages(
  account TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL,
  message_id TEXT NOT NULL, refs TEXT NOT NULL, subject TEXT NOT NULL,
  sender TEXT NOT NULL, recipients TEXT NOT NULL, cc TEXT NOT NULL,
  date INTEGER NOT NULL, unread INTEGER NOT NULL, starred INTEGER NOT NULL,
  snippet TEXT NOT NULL, attachments INTEGER NOT NULL, automated INTEGER NOT NULL, git TEXT,
  raw BLOB, PRIMARY KEY(account, folder, uid));
CREATE INDEX IF NOT EXISTS messages_date ON messages(date DESC);
";
const VERSION: i64 = 2;
const SNIPPET_RULE_GLOB: &str = "*[─━═][─━═][─━═]*";

#[derive(Default, Debug)]
pub struct Checkpoint {
    pub validity: Option<u32>,
    pub next: Option<u32>,
    pub count: Option<u32>,
    pub modseq: Option<u64>,
    pub checked: Option<i64>,
    pub full: Option<i64>,
    pub flags: Option<i64>,
    pub days: Option<u32>,
    pub offline: u8,
}

const COLUMNS: &str = "m.account, m.folder, f.role, m.uid, m.message_id, m.refs, m.subject, m.sender,
    m.recipients, m.cc, m.date, m.unread, m.starred, m.snippet, m.attachments, m.automated, m.git";

fn message(r: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    Ok(Message {
        account: r.get(0)?, folder: r.get(1)?, role: r.get(2)?, uid: r.get(3)?, message_id: r.get(4)?,
        references: from_json(r.get(5)?), subject: r.get(6)?, from: from_json(r.get(7)?),
        to: from_json(r.get(8)?), cc: from_json(r.get(9)?), date: r.get(10)?, unread: r.get(11)?, starred: r.get(12)?,
        snippet: parse::clean_cached_snippet(r.get(13)?), attachments: r.get(14)?, automated: r.get(15)?, git: r.get::<_, Option<String>>(16)?.and_then(|s| serde_json::from_str(&s).ok()),
    })
}

fn json<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_default()
}
fn from_json<T: serde::de::DeserializeOwned + Default>(s: String) -> T {
    serde_json::from_str(&s).unwrap_or_default()
}

impl Store {
    pub fn open(path: &Path) -> Res<Self> {
        let db = Connection::open(path)?;
        #[cfg(unix)]
        {
            // Письма — личные данные: файл читает только владелец.
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        db.pragma_update(None, "secure_delete", "ON")?;
        Self::init(db)
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(mut db: Connection) -> Res<Self> {
        let v: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if v > VERSION {
            return Err(MailError::new("input", "Mail cache was created by a newer GitStream"));
        }
        db.pragma_update(None, "recursive_triggers", "ON")?;
        let tx = db.transaction()?;
        tx.execute_batch(SCHEMA)?;
        tx.execute_batch(workflow::SCHEMA)?;
        if v < 2 {
            // Первая сверка восстановит курсоры, не удаляя уже сохранённые тела.
            tx.execute_batch("
              ALTER TABLE folders ADD COLUMN uid_next INTEGER;
              ALTER TABLE folders ADD COLUMN messages_count INTEGER;
              ALTER TABLE folders ADD COLUMN highest_modseq TEXT;
              ALTER TABLE folders ADD COLUMN last_full_sync INTEGER;
              ALTER TABLE folders ADD COLUMN flags_at INTEGER;
              ALTER TABLE folders ADD COLUMN window_days INTEGER;
              ALTER TABLE folders ADD COLUMN offline INTEGER NOT NULL DEFAULT 0;
              ALTER TABLE messages ADD COLUMN rfc_size INTEGER;
              ALTER TABLE messages ADD COLUMN prefetched INTEGER NOT NULL DEFAULT 0;
              CREATE TABLE cache_size(bytes INTEGER NOT NULL);
              INSERT INTO cache_size SELECT coalesce(sum(length(raw)),0) FROM messages;
              CREATE TRIGGER cache_added AFTER INSERT ON messages WHEN new.raw IS NOT NULL BEGIN
                UPDATE cache_size SET bytes=bytes+length(new.raw);
              END;
              CREATE TRIGGER cache_removed AFTER DELETE ON messages WHEN old.raw IS NOT NULL BEGIN
                UPDATE cache_size SET bytes=bytes-length(old.raw);
              END;
              CREATE TRIGGER cache_updated AFTER UPDATE OF raw ON messages BEGIN
                UPDATE cache_size SET bytes=bytes+coalesce(length(new.raw),0)-coalesce(length(old.raw),0);
              END;
              CREATE INDEX cached_by_date ON messages(date,uid) WHERE raw IS NOT NULL;
              CREATE TABLE folder_lists(account TEXT PRIMARY KEY, refreshed_at INTEGER NOT NULL);")?;
            tx.pragma_update(None, "user_version", VERSION)?;
        }
        // Старый лимит мог отсечь начало письма, поэтому удалять черту из выдержки недостаточно.
        let legacy = {
            let mut query = tx.prepare("SELECT rowid FROM messages WHERE raw IS NOT NULL AND snippet GLOB ?1")?;
            let rows = query.query_map([SNIPPET_RULE_GLOB], |r| r.get::<_, i64>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        if !legacy.is_empty() {
            let mut read = tx.prepare("SELECT raw FROM messages WHERE rowid=?1")?;
            let mut write = tx.prepare("UPDATE messages SET snippet=?2 WHERE rowid=?1")?;
            for rowid in legacy {
                let raw: Vec<u8> = read.query_row([rowid], |r| r.get(0))?;
                if let Some(snippet) = parse::snippet_from_raw(&raw) {
                    write.execute(params![rowid, snippet])?;
                }
            }
        }
        tx.commit()?;
        // Журнал живёт только в этом процессе. На запуске UI получает снимок,
        // затем по ревизии запрашивает только изменившиеся ключи, в том числе после MOVE.
        db.execute_batch("
          CREATE TEMP TABLE changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT, folder TEXT, uid INTEGER);
          CREATE TEMP TRIGGER added AFTER INSERT ON messages BEGIN
            INSERT INTO changes(account,folder,uid) VALUES(new.account,new.folder,new.uid);
          END;
          CREATE TEMP TRIGGER removed AFTER DELETE ON messages BEGIN
            INSERT INTO changes(account,folder,uid) VALUES(old.account,old.folder,old.uid);
          END;
          CREATE TEMP TRIGGER moved AFTER UPDATE OF folder,uid ON messages BEGIN
            INSERT INTO changes(account,folder,uid) VALUES(old.account,old.folder,old.uid);
            INSERT INTO changes(account,folder,uid) VALUES(new.account,new.folder,new.uid);
          END;
          CREATE TEMP TRIGGER edited AFTER UPDATE OF unread,starred,attachments,snippet ON messages
          WHEN old.unread != new.unread OR old.starred != new.starred OR old.attachments != new.attachments OR old.snippet != new.snippet BEGIN
            INSERT INTO changes(account,folder,uid) VALUES(new.account,new.folder,new.uid);
          END;
          CREATE TEMP TRIGGER checked AFTER UPDATE OF synced_at ON folders WHEN new.synced_at IS NOT NULL BEGIN
            INSERT INTO changes(account,folder,uid) VALUES(new.account,new.path,-1);
          END;
          CREATE TEMP TRIGGER role_changed AFTER UPDATE OF role ON folders WHEN old.role != new.role BEGIN
            INSERT INTO changes(account,folder,uid) SELECT account,folder,uid FROM messages WHERE account=new.account AND folder=new.path;
          END;")?;
        Ok(Self { db, cache_limit: 512 * 1024 * 1024 })
    }

    pub fn list_due(&self, account: &str, now: i64) -> Res<bool> {
        let last = self.db.query_row("SELECT refreshed_at FROM folder_lists WHERE account=?1", [account], |r| r.get::<_, i64>(0)).optional()?;
        Ok(last.is_none_or(|t| !(0..3600).contains(&(now-t))))
    }

    /// Обновляет список папок; исчезнувшие удаляет вместе с письмами.
    pub fn set_folders(&mut self, account: &str, folders: &[Folder]) -> Res<()> {
        let changed = self.folders(account)? != folders;
        let tx = self.db.transaction()?;
        tx.execute("INSERT OR REPLACE INTO folder_lists VALUES(?1,?2)", params![account,super::engine::now()])?;
        if !changed {
            tx.commit()?;
            return Ok(());
        }
        tx.execute("INSERT INTO changes(account,folder,uid) VALUES(?1,'',0)", [account])?;
        for (pos, f) in folders.iter().enumerate() {
            tx.execute(
                "INSERT INTO folders(account, path, name, role, pos) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(account, path) DO UPDATE SET name=?3, role=?4, pos=?5",
                params![account, f.path, f.name, f.role, pos as i64],
            )?;
        }
        let keep = json(&folders.iter().map(|f| &f.path).collect::<Vec<_>>());
        tx.execute("DELETE FROM messages WHERE account=?1 AND folder NOT IN (SELECT value FROM json_each(?2))", params![account, keep])?;
        tx.execute("DELETE FROM folders WHERE account=?1 AND path NOT IN (SELECT value FROM json_each(?2))", params![account, keep])?;
        tx.commit()?;
        Ok(())
    }

    pub fn folders(&self, account: &str) -> Res<Vec<Folder>> {
        let mut st = self.db.prepare_cached("SELECT path, name, role FROM folders WHERE account=?1 ORDER BY pos")?;
        let rows = st.query_map([account], |r| Ok(Folder { path: r.get(0)?, name: r.get(1)?, role: r.get(2)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn synced_at(&self, account: &str) -> Res<Option<i64>> {
        Ok(self.db.query_row("SELECT MAX(synced_at) FROM folders WHERE account=?1", [account], |r| r.get(0))?)
    }

    pub fn checkpoint(&self, account: &str, folder: &str) -> Res<Checkpoint> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT uid_validity,uid_next,messages_count,highest_modseq,synced_at,last_full_sync,window_days,offline,flags_at
             FROM folders WHERE account=?1 AND path=?2",
            )?
            .query_row([account, folder], |r| {
                Ok(Checkpoint {
                    validity: r.get(0)?,
                    next: r.get(1)?,
                    count: r.get(2)?,
                    modseq: r.get::<_, Option<String>>(3)?.and_then(|v| v.parse().ok()),
                    checked: r.get(4)?,
                    full: r.get(5)?,
                    days: r.get(6)?,
                    offline: r.get(7)?,
                    flags: r.get(8)?,
                })
            })?)
    }

    pub fn mark_synced(&self, account: &str, folder: &str, point: &Checkpoint) -> Res<()> {
        self.db.execute(
            "UPDATE folders SET uid_next=?3,messages_count=?4,highest_modseq=?5,synced_at=?6,last_full_sync=?7,window_days=?8,offline=?9,flags_at=?10
             WHERE account=?1 AND path=?2",
            params![
                account,
                folder,
                point.next,
                point.count,
                point.modseq.map(|m| m.to_string()),
                point.checked,
                point.full,
                point.days,
                point.offline,
                point.flags
            ],
        )?;
        Ok(())
    }

    pub fn atomic<T>(&self, work: impl FnOnce(&Self) -> Res<T>) -> Res<T> {
        let tx = self.db.unchecked_transaction()?;
        let result = work(self)?;
        tx.commit()?;
        Ok(result)
    }

    /// UIDVALIDITY сменился — старые номера писем больше ничего не значат.
    pub fn check_validity(&self, account: &str, folder: &str, validity: u32) -> Res<()> {
        let old: Option<Option<u32>> = self.db
            .query_row("SELECT uid_validity FROM folders WHERE account=?1 AND path=?2", [account, folder], |r| r.get(0))
            .optional()?;
        if old.flatten() != Some(validity) {
            self.atomic(|s| {
                s.db.execute("DELETE FROM messages WHERE account=?1 AND folder=?2", [account, folder])?;
                s.db.execute("UPDATE folders SET uid_validity=?3,uid_next=NULL,messages_count=NULL,highest_modseq=NULL,
                    synced_at=NULL,last_full_sync=NULL,flags_at=NULL,window_days=NULL,offline=0 WHERE account=?1 AND path=?2", params![account, folder, validity])?;
                Ok(())
            })?;
        }
        Ok(())
    }

    pub fn uids(&self, account: &str, folder: &str) -> Res<Vec<u32>> {
        let mut st = self.db.prepare_cached("SELECT uid FROM messages WHERE account=?1 AND folder=?2")?;
        let rows = st.query_map([account, folder], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert(&self, account: &str, folder: &str, uid: u32, m: &Meta, received: i64, unread: bool, starred: bool, raw: Option<&[u8]>, size: Option<u32>) -> Res<()> {
        self.db.prepare_cached(
            "INSERT OR IGNORE INTO messages(account,folder,uid,message_id,refs,subject,sender,recipients,cc,date,unread,starred,snippet,attachments,automated,git,raw,rfc_size)
             SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18
             WHERE EXISTS(SELECT 1 FROM folders WHERE account=?1 AND path=?2)",
        )?
        .execute(params![
            account, folder, uid, m.message_id, json(&m.references), m.subject, json(&m.from), json(&m.to), json(&m.cc),
            m.date.unwrap_or(received), unread, starred, m.snippet, m.attachments, m.automated, m.git.as_ref().map(json), raw,size
        ])?;
        Ok(())
    }

    pub fn set_flags(&self, account: &str, folder: &str, uid: u32, unread: Option<bool>, starred: Option<bool>) -> Res<()> {
        self.db.prepare_cached("UPDATE messages SET unread=COALESCE(?4,unread), starred=COALESCE(?5,starred) WHERE account=?1 AND folder=?2 AND uid=?3 AND (unread!=?4 OR starred!=?5)")?
            .execute(params![account, folder, uid, unread, starred])?;
        Ok(())
    }

    pub fn remove(&self, account: &str, folder: &str, uids: &[u32]) -> Res<()> {
        self.db.execute(
            "DELETE FROM messages WHERE account=?1 AND folder=?2 AND uid IN (SELECT value FROM json_each(?3))",
            params![account, folder, json(&uids)],
        )?;
        Ok(())
    }

    /// Письмо переехало в другую папку и получило новый номер.
    pub fn relocate(&self, account: &str, folder: &str, uid: u32, new_folder: &str, new_uid: u32) -> Res<()> {
        self.db.execute(
            "UPDATE OR REPLACE messages SET folder=?4, uid=?5 WHERE account=?1 AND folder=?2 AND uid=?3",
            params![account, folder, uid, new_folder, new_uid],
        )?;
        Ok(())
    }

    pub fn raw(&self, account: &str, folder: &str, uid: u32) -> Res<Option<Vec<u8>>> {
        let v: Option<Option<Vec<u8>>> = self.db
            .query_row("SELECT raw FROM messages WHERE account=?1 AND folder=?2 AND uid=?3", params![account, folder, uid], |r| r.get(0))
            .optional()?;
        Ok(v.flatten())
    }

    pub fn set_raw(&self, account: &str, folder: &str, uid: u32, raw: &[u8], body: &Body) -> Res<()> {
        self.db.execute(
            "UPDATE messages SET raw=?4, attachments=?5,
                snippet=CASE WHEN snippet GLOB ?6 THEN ?7 ELSE snippet END
             WHERE account=?1 AND folder=?2 AND uid=?3",
            params![account, folder, uid, raw, !body.attachments.is_empty(), SNIPPET_RULE_GLOB, parse::snippet(&body.text)],
        )?;
        Ok(())
    }

    pub fn messages(&self) -> Res<Vec<Message>> {
        let mut st = self.db.prepare_cached(&format!("SELECT {COLUMNS} FROM messages m JOIN folders f
            ON f.account=m.account AND f.path=m.folder ORDER BY m.date DESC,m.uid DESC"))?;
        let rows = st.query_map([], message)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn known(&self, account: &str, folder: &str, uids: &[u32]) -> Res<std::collections::HashSet<u32>> {
        let mut st = self.db.prepare_cached("SELECT uid FROM messages WHERE account=?1 AND folder=?2 AND uid IN (SELECT value FROM json_each(?3))")?;
        let rows = st.query_map(params![account, folder, json(&uids)], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn by_uids(&self, account: &str, folder: &str, uids: &[u32]) -> Res<Vec<Message>> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }
        let mut st = self.db.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM messages m JOIN folders f
             ON f.account=m.account AND f.path=m.folder WHERE m.account=?1 AND m.folder=?2 AND m.uid IN (SELECT value FROM json_each(?3))
             ORDER BY m.date DESC,m.uid DESC"
        ))?;
        let rows = st.query_map(params![account, folder, json(&uids)], message)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn vanished(&self, account: &str, folder: &str, range: &std::ops::RangeInclusive<u32>) -> Res<()> {
        self.db.prepare_cached("DELETE FROM messages WHERE account=?1 AND folder=?2 AND uid BETWEEN min(?3,?4) AND max(?3,?4)")?.execute(params![
            account,
            folder,
            range.start(),
            range.end()
        ])?;
        Ok(())
    }

    /// Ошибка оптимистической операции: вернуть состояние затронутых строк,
    /// даже если операция не успела изменить кэш.
    pub fn revisit(&self, keys: &[(String, String, u32)]) -> Res<()> {
        if !keys.is_empty() {
            self.db.execute(
                "INSERT INTO changes(account,folder,uid)
                SELECT value->>0,value->>1,value->>2 FROM json_each(?1)",
                [json(&keys)],
            )?;
        }
        Ok(())
    }

    pub fn changes(&self, after: Option<i64>) -> Res<Changes> {
        let revision = self.db.query_row("SELECT coalesce((SELECT seq FROM temp.sqlite_sequence WHERE name='changes'),0)", [], |r| r.get(0))?;
        let mut result = Changes { revision, ..Default::default() };
        let Some(after) = after else {
            result.updates = self.messages()?;
            result.folders_changed = true;
            return Ok(result);
        };
        // Предыдущую порцию можно удалить только после подтверждения её получения.
        self.db.execute("DELETE FROM changes WHERE seq<=?1", [after])?;
        if after == revision {
            return Ok(result);
        }
        let mut st = self.db.prepare_cached(&format!(
            "SELECT {COLUMNS},d.account,d.folder,d.uid,f.synced_at
          FROM (SELECT DISTINCT account,folder,uid FROM changes WHERE seq>?1) d
          LEFT JOIN folders f ON f.account=d.account AND f.path=d.folder
          LEFT JOIN messages m ON m.account=d.account AND m.folder=d.folder AND m.uid=d.uid"
        ))?;
        let mut rows = st.query([after])?;
        while let Some(r) = rows.next()? {
            match r.get::<_, i64>(19)? {
                -1 => {
                    if let Some(t) = r.get::<_, Option<i64>>(20)? {
                        result.synced.entry(r.get(17)?).and_modify(|v| *v = (*v).max(t)).or_insert(t);
                    }
                }
                0 => result.folders_changed = true,
                _ if r.get::<_, Option<u32>>(3)?.is_none() => result.removed.push((r.get(17)?, r.get(18)?, r.get(19)?)),
                _ => result.updates.push(message(r)?),
            }
        }
        Ok(result)
    }

    pub fn uncached(&self, account: &str, folder: &str, mode: u8, limit: u32, only: Option<&[u32]>) -> Res<Vec<u32>> {
        let filter = if only.is_some() { "uid IN (SELECT value FROM json_each(?5))" } else { "?5 IS NULL" };
        let mut st = self.db.prepare_cached(&format!(
            "SELECT uid FROM messages WHERE account=?1 AND folder=?2 AND raw IS NULL
            AND prefetched<?3 AND coalesce(rfc_size,0)<=?4 AND (attachments=0 OR ?3=2) AND {filter} ORDER BY date DESC"
        ))?;
        let rows = st.query_map(params![account, folder, mode, limit, only.map(|uids| json(&uids))], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Не запрашиваем тело, которое тут же пришлось бы вытеснить. Сравнение
    /// с самым старым кэшированным письмом использует индекс cached_by_date.
    pub fn can_prefetch(&self, account: &str, folder: &str, uid: u32, size: u32) -> Res<bool> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT bytes+?4<=?5 OR
            (SELECT date FROM messages WHERE account=?1 AND folder=?2 AND uid=?3) >=
            (SELECT date FROM messages WHERE raw IS NOT NULL ORDER BY date,uid LIMIT 1)
            FROM cache_size",
            )?
            .query_row(params![account, folder, uid, size, self.cache_limit], |r| r.get(0))?)
    }

    pub fn prefetched(&self, account: &str, folder: &str, uid: u32, mode: u8) -> Res<()> {
        self.db
            .prepare_cached("UPDATE messages SET prefetched=?4 WHERE account=?1 AND folder=?2 AND uid=?3")?
            .execute(params![account, folder, uid, mode])?;
        Ok(())
    }

    pub fn trim_cache(&self) -> Res<()> {
        let bytes: i64 = self.db.query_row("SELECT bytes FROM cache_size", [], |r| r.get(0))?;
        if bytes > self.cache_limit {
            let mut ids = Vec::new();
            let mut excess = bytes - self.cache_limit;
            {
                let mut st = self.db.prepare_cached("SELECT rowid, length(raw) FROM messages WHERE raw IS NOT NULL ORDER BY date, uid")?;
                let mut rows = st.query([])?;
                while let Some(row) = rows.next()? {
                    ids.push(row.get::<_, i64>(0)?);
                    excess -= row.get::<_, i64>(1)?;
                    if excess <= 0 {
                        break;
                    }
                }
            }
            self.db.execute("UPDATE messages SET raw=NULL,prefetched=2 WHERE rowid IN (SELECT value FROM json_each(?1))", [json(&ids)])?;
        }
        Ok(())
    }

    pub fn remove_account(&self, account: &str) -> Res<()> {
        self.db.execute("DELETE FROM messages WHERE account=?1", [account])?;
        self.db.execute("DELETE FROM folders WHERE account=?1", [account])?;
        self.db.execute("DELETE FROM folder_lists WHERE account=?1", [account])?;
        self.db.execute("DELETE FROM outbox WHERE account=?1", [account])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(path: &str, role: &str) -> Folder {
        Folder { path: path.into(), name: path.into(), role: role.into() }
    }
    fn meta(subject: &str) -> Meta {
        Meta { subject: subject.into(), message_id: format!("{subject}@x"), ..Default::default() }
    }

    #[test]
    fn migrates_v1_without_losing_cached_mail() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(SCHEMA).unwrap();
        db.execute_batch(
            "
                PRAGMA user_version=1;
                INSERT INTO folders VALUES('a','INBOX','Inbox','inbox',0,42,777);
                INSERT INTO messages VALUES('a','INBOX',123,'m','[]','saved','{}','[]','[]',1,0,1,'preview',0,0,NULL,x'726177');
            ",
        )
        .unwrap();
        let s = Store::init(db).unwrap();
        let m = &s.messages().unwrap()[0];
        assert_eq!((m.subject.as_str(), m.unread, m.starred), ("saved", false, true));
        assert_eq!(s.raw("a", "INBOX", 123).unwrap().unwrap(), b"raw");
        let mut p = s.checkpoint("a", "INBOX").unwrap();
        assert_eq!((p.validity, p.checked, p.next), (Some(42), Some(777), None));
        p.next = Some(124);
        p.modseq = Some(u64::MAX);
        s.mark_synced("a", "INBOX", &p).unwrap();
        assert_eq!(s.checkpoint("a", "INBOX").unwrap().modseq, Some(u64::MAX));
        s.check_validity("a", "INBOX", 43).unwrap();
        let p = s.checkpoint("a", "INBOX").unwrap();
        assert_eq!((p.checked, p.modseq, p.next), (None, None, None));
    }

    #[test]
    fn repairs_legacy_previews_from_cached_or_fetched_bodies() {
        let path = std::env::temp_dir().join(format!("gitstream-preview-{}.db", std::process::id()));
        let mut st = Store::open(&path).unwrap();
        st.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        let mut old = meta("approval");
        old.snippet = "────── Approval ──────…".into();
        let raw = "Content-Type: text/plain; charset=utf-8\r\n\r\n──────\r\nApproval\r\n──────\r\nA decision was made.".as_bytes();
        st.insert("a", "INBOX", 1, &old, 1, false, false, Some(raw), None).unwrap();
        st.insert("a", "INBOX", 2, &old, 2, false, false, None, None).unwrap();

        drop(st);
        let st = Store::open(&path).unwrap();
        let messages = st.messages().unwrap();
        assert_eq!(messages[0].snippet, "Approval");
        assert_eq!(messages[1].snippet, "Approval A decision was made.");
        let revision = st.changes(None).unwrap().revision;

        st.set_raw("a", "INBOX", 2, raw, &parse::body(raw, false)).unwrap();
        let changes = st.changes(Some(revision)).unwrap();
        assert_eq!(changes.updates.len(), 1);
        assert_eq!(changes.updates[0].snippet, "Approval A decision was made.");
        drop(st);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn delta_handles_flags_moves_deletes_and_retries() {
        let mut s = Store::memory();
        let folders = [folder("INBOX", "inbox"), folder("Sent", "sent")];
        s.set_folders("a", &folders).unwrap();
        let base = s.changes(None).unwrap().revision;
        s.insert("a", "INBOX", 1, &meta("one"), 10, true, false, None, None).unwrap();
        s.set_flags("a", "INBOX", 1, None, Some(true)).unwrap();
        let changes = s.changes(Some(base)).unwrap();
        assert_eq!(changes.updates.len(), 1);
        assert!(changes.updates[0].starred);
        assert_eq!(s.changes(Some(base)).unwrap().updates.len(), 1);
        s.set_folders("a", &folders).unwrap();
        s.set_flags("a", "INBOX", 1, None, Some(true)).unwrap();
        let empty = s.changes(Some(changes.revision)).unwrap();
        assert_eq!(empty.revision, changes.revision);
        assert!(empty.updates.is_empty() && empty.removed.is_empty() && !empty.folders_changed);
        s.relocate("a", "INBOX", 1, "Sent", 4).unwrap();
        let moved = s.changes(Some(empty.revision)).unwrap();
        assert_eq!(moved.removed, [("a".into(), "INBOX".into(), 1)]);
        assert_eq!(moved.updates[0].uid, 4);
        s.revisit(&[("a".into(), "Sent".into(), 4)]).unwrap();
        assert_eq!(s.changes(Some(moved.revision)).unwrap().updates[0].uid, 4);
        s.vanished("a", "Sent", &(1..=u32::MAX)).unwrap();
        s.mark_synced("a", "Sent", &Checkpoint { checked: Some(111), ..Default::default() }).unwrap();
        let gone = s.changes(Some(moved.revision)).unwrap();
        assert_eq!(gone.removed, [("a".into(), "Sent".into(), 4)]);
        assert_eq!(gone.synced["a"], 111);
        assert!(gone.updates.is_empty());
    }

    #[test]
    fn cache_evicts_only_bodies_and_does_not_download_them_again() {
        let mut s = Store::memory();
        s.cache_limit = 5;
        s.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        for uid in 1..=2 {
            s.insert("a", "INBOX", uid, &meta("one"), uid.into(), true, false, Some(b"raw"), Some(3)).unwrap();
        }
        s.trim_cache().unwrap();
        assert!(s.raw("a", "INBOX", 1).unwrap().is_none());
        assert_eq!(s.raw("a", "INBOX", 2).unwrap().unwrap(), b"raw");
        assert!(s.uncached("a", "INBOX", 2, 100, None).unwrap().is_empty());
        assert!(!s.can_prefetch("a", "INBOX", 1, 3).unwrap());
        assert_eq!(s.messages().unwrap().len(), 2);
        s.remove_account("a").unwrap();
        let bytes: i64 = s.db.query_row("SELECT bytes FROM cache_size", [], |r| r.get(0)).unwrap();
        assert_eq!(bytes, 0);
    }

    #[test]
    fn stores_flags_and_reads_back() {
        let mut s = Store::memory();
        s.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        s.insert("a", "INBOX", 1, &meta("one"), 10, true, false, Some(b"raw"), None).unwrap();
        s.insert("a", "INBOX", 2, &meta("two"), 20, true, false, None, None).unwrap();
        s.set_flags("a", "INBOX", 1, Some(false), None).unwrap();
        s.set_flags("a", "INBOX", 1, None, Some(true)).unwrap();
        let m = s.messages().unwrap();
        assert_eq!(m.iter().map(|m| m.subject.as_str()).collect::<Vec<_>>(), ["two", "one"]);
        assert_eq!((m[1].unread, m[1].starred, m[1].role.as_str()), (false, true, "inbox"));
        assert_eq!(s.raw("a", "INBOX", 1).unwrap().as_deref(), Some(&b"raw"[..]));
        assert_eq!(s.raw("a", "INBOX", 2).unwrap(), None);
    }

    #[test]
    fn new_uidvalidity_drops_old_numbers() {
        let mut s = Store::memory();
        s.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        s.check_validity("a", "INBOX", 7).unwrap();
        s.insert("a", "INBOX", 1, &meta("one"), 10, true, false, None, None).unwrap();
        s.check_validity("a", "INBOX", 7).unwrap();
        assert_eq!(s.uids("a", "INBOX").unwrap(), [1]);
        s.check_validity("a", "INBOX", 8).unwrap();
        assert!(s.uids("a", "INBOX").unwrap().is_empty());
    }

    #[test]
    fn missing_folder_and_account_are_cleaned() {
        let mut s = Store::memory();
        for a in ["a", "b"] {
            s.set_folders(a, &[folder("INBOX", "inbox"), folder("Old", "custom")]).unwrap();
            s.insert(a, "INBOX", 1, &meta("x"), 1, false, false, None, None).unwrap();
            s.insert(a, "Old", 1, &meta("y"), 1, false, false, None, None).unwrap();
        }
        s.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        assert_eq!(s.messages().unwrap().len(), 3);
        s.remove_account("b").unwrap();
        assert_eq!(s.messages().unwrap().len(), 1);
        assert!(s.folders("b").unwrap().is_empty());
    }
}
