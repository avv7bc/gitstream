//! Кэш писем на диске (SQLite). Источник правды — сервер, кэш можно удалить без потерь.
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::parse::Meta;
use super::types::{Folder, Message, Res};

pub struct Store {
    db: Connection,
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
/// Меняется вместе со схемой или разбором писем: старый кэш просто скачивается заново.
const VERSION: i64 = 1;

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

    fn init(db: Connection) -> Res<Self> {
        let v: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if v != VERSION {
            db.execute_batch("DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS folders;")?;
            db.pragma_update(None, "user_version", VERSION)?;
        }
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    /// Обновляет список папок; исчезнувшие удаляет вместе с письмами.
    pub fn set_folders(&mut self, account: &str, folders: &[Folder]) -> Res<()> {
        let tx = self.db.transaction()?;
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

    pub fn folder_synced(&self, account: &str, folder: &str) -> Res<bool> {
        let v: Option<Option<i64>> = self.db
            .query_row("SELECT synced_at FROM folders WHERE account=?1 AND path=?2", [account, folder], |r| r.get(0))
            .optional()?;
        Ok(v.flatten().is_some())
    }

    pub fn mark_synced(&self, account: &str, folder: &str, now: i64) -> Res<()> {
        self.db.execute("UPDATE folders SET synced_at=?3 WHERE account=?1 AND path=?2", params![account, folder, now])?;
        Ok(())
    }

    /// UIDVALIDITY сменился — старые номера писем больше ничего не значат.
    pub fn check_validity(&self, account: &str, folder: &str, validity: u32) -> Res<()> {
        let old: Option<Option<u32>> = self.db
            .query_row("SELECT uid_validity FROM folders WHERE account=?1 AND path=?2", [account, folder], |r| r.get(0))
            .optional()?;
        if old.flatten() != Some(validity) {
            self.db.execute("DELETE FROM messages WHERE account=?1 AND folder=?2", [account, folder])?;
            self.db.execute("UPDATE folders SET uid_validity=?3 WHERE account=?1 AND path=?2", params![account, folder, validity])?;
        }
        Ok(())
    }

    pub fn uids(&self, account: &str, folder: &str) -> Res<Vec<u32>> {
        let mut st = self.db.prepare_cached("SELECT uid FROM messages WHERE account=?1 AND folder=?2")?;
        let rows = st.query_map([account, folder], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert(&self, account: &str, folder: &str, uid: u32, m: &Meta, received: i64, unread: bool, starred: bool, raw: Option<&[u8]>) -> Res<()> {
        self.db.prepare_cached(
            "INSERT OR REPLACE INTO messages VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
        )?
        .execute(params![
            account, folder, uid, m.message_id, json(&m.references), m.subject, json(&m.from), json(&m.to), json(&m.cc),
            m.date.unwrap_or(received), unread, starred, m.snippet, m.attachments, m.automated, m.git.as_ref().map(json), raw
        ])?;
        Ok(())
    }

    pub fn set_flags(&self, account: &str, folder: &str, uid: u32, unread: Option<bool>, starred: Option<bool>) -> Res<()> {
        self.db.prepare_cached("UPDATE messages SET unread=COALESCE(?4,unread), starred=COALESCE(?5,starred) WHERE account=?1 AND folder=?2 AND uid=?3")?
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

    pub fn set_raw(&self, account: &str, folder: &str, uid: u32, raw: &[u8], attachments: bool) -> Res<()> {
        self.db.execute(
            "UPDATE messages SET raw=?4, attachments=?5 WHERE account=?1 AND folder=?2 AND uid=?3",
            params![account, folder, uid, raw, attachments],
        )?;
        Ok(())
    }

    pub fn messages(&self) -> Res<Vec<Message>> {
        let mut st = self.db.prepare_cached(
            "SELECT m.account, m.folder, f.role, m.uid, m.message_id, m.refs, m.subject, m.sender, m.recipients, m.cc,
                    m.date, m.unread, m.starred, m.snippet, m.attachments, m.automated, m.git
             FROM messages m JOIN folders f ON f.account=m.account AND f.path=m.folder ORDER BY m.date DESC, m.uid DESC",
        )?;
        let rows = st.query_map([], |r| {
            Ok(Message {
                account: r.get(0)?, folder: r.get(1)?, role: r.get(2)?, uid: r.get(3)?, message_id: r.get(4)?,
                references: from_json(r.get(5)?), subject: r.get(6)?, from: from_json(r.get(7)?),
                to: from_json(r.get(8)?), cc: from_json(r.get(9)?), date: r.get(10)?, unread: r.get(11)?,
                starred: r.get(12)?, snippet: r.get(13)?, attachments: r.get(14)?, automated: r.get(15)?,
                git: r.get::<_, Option<String>>(16)?.and_then(|s| serde_json::from_str(&s).ok()),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn remove_account(&self, account: &str) -> Res<()> {
        self.db.execute("DELETE FROM messages WHERE account=?1", [account])?;
        self.db.execute("DELETE FROM folders WHERE account=?1", [account])?;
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
    fn stores_flags_and_reads_back() {
        let mut s = Store::memory();
        s.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        s.insert("a", "INBOX", 1, &meta("one"), 10, true, false, Some(b"raw")).unwrap();
        s.insert("a", "INBOX", 2, &meta("two"), 20, true, false, None).unwrap();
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
        s.insert("a", "INBOX", 1, &meta("one"), 10, true, false, None).unwrap();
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
            s.insert(a, "INBOX", 1, &meta("x"), 1, false, false, None).unwrap();
            s.insert(a, "Old", 1, &meta("y"), 1, false, false, None).unwrap();
        }
        s.set_folders("a", &[folder("INBOX", "inbox")]).unwrap();
        assert_eq!(s.messages().unwrap().len(), 3);
        s.remove_account("b").unwrap();
        assert_eq!(s.messages().unwrap().len(), 1);
        assert!(s.folders("b").unwrap().is_empty());
    }
}
