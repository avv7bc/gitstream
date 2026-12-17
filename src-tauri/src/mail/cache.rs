use super::{Filter, MessageId, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::path::Path;

pub fn open(file: &Path) -> Result<Connection> {
    let dir = file.parent().ok_or("cache")?;
    std::fs::create_dir_all(dir).map_err(|_| "cache")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|_| "cache")?;
    }
    let db = Connection::open(file).map_err(|_| "cache")?;
    init(&db)?;
    Ok(db)
}

fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS pages (folder TEXT,filter INTEGER,page INTEGER,validity INTEGER,data TEXT,PRIMARY KEY(folder,filter,page));
    CREATE TABLE IF NOT EXISTS bodies(folder TEXT,validity INTEGER,uid INTEGER,raw BLOB,PRIMARY KEY(folder,validity,uid));").map_err(|_|"cache")
}

pub fn page(db: &Connection, folder: &str, filter: Filter, page: u32) -> Result<Value> {
    let raw: Option<String> = db
        .query_row(
            "SELECT data FROM pages WHERE folder=? AND filter=? AND page=?",
            params![folder, filter as u8, page],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| "cache")?;
    Ok(raw
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

pub fn store(db: &Connection, folder: &str, filter: Filter, page: u32, data: &Value) -> Result<()> {
    let validity = data["validity"].as_u64().ok_or("cache")?;
    let tx = db.unchecked_transaction().map_err(|_| "cache")?;
    for table in ["pages", "bodies"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE folder=? AND validity<>?"),
            params![folder, validity],
        )
        .map_err(|_| "cache")?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO pages VALUES(?,?,?,?,?)",
        params![folder, filter as u8, page, validity, data.to_string()],
    )
    .map_err(|_| "cache")?;
    tx.execute("DELETE FROM pages WHERE rowid IN (SELECT rowid FROM pages ORDER BY rowid DESC LIMIT -1 OFFSET 128)",[]).map_err(|_|"cache")?;
    tx.commit().map_err(|_| "cache")
}

pub fn read(db: &Connection, m: &MessageId) -> Result<Option<Vec<u8>>> {
    db.query_row(
        "SELECT raw FROM bodies WHERE folder=? AND validity=? AND uid=?",
        params![m.folder, m.validity, m.uid],
        |r| r.get(0),
    )
    .optional()
    .map_err(|_| "cache")
}

pub fn put(db: &Connection, m: &MessageId, raw: &[u8]) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO bodies VALUES(?,?,?,?)",
        params![m.folder, m.validity, m.uid, raw],
    )
    .map_err(|_| "cache")?;
    db.execute("DELETE FROM bodies WHERE rowid IN (SELECT rowid FROM (SELECT rowid, sum(length(raw)) OVER (ORDER BY rowid DESC) AS bytes FROM bodies) WHERE bytes>67108864)",[]).map_err(|_|"cache")?;
    Ok(())
}

pub fn change(
    db: &Connection,
    folder: &str,
    validity: u32,
    uids: &[u32],
    flag: Option<(&str, bool)>,
) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(|_| "cache")?;
    let mut stmt = tx
        .prepare("SELECT rowid,data,filter FROM pages WHERE folder=? AND validity=?")
        .map_err(|_| "cache")?;
    let items = stmt
        .query_map(params![folder, validity], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, u8>(2)?,
            ))
        })
        .map_err(|_| "cache")?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| "cache")?;
    drop(stmt);
    for (row, data, filter) in items {
        let mut page: Value = serde_json::from_str(&data).map_err(|_| "cache")?;
        let rows = page["messages"].as_array_mut().ok_or("cache")?;
        let len = rows.len();
        let mut unread_delta = 0;
        rows.retain_mut(|m| {
            if !uids.contains(&(m["uid"].as_u64().unwrap_or_default() as u32)) {
                return true;
            }
            let unread = m["seen"] == false;
            if let Some((field, value)) = flag {
                m[field] = value.into();
                unread_delta += i64::from(m["seen"] == false) - i64::from(unread);
                !(filter == Filter::Unseen as u8 && m["seen"] == true
                    || filter == Filter::Starred as u8 && m["starred"] == false)
            } else {
                unread_delta -= i64::from(unread);
                false
            }
        });
        let removed = len - rows.len();
        page["total"] = page["total"]
            .as_u64()
            .unwrap_or_default()
            .saturating_sub(removed as u64)
            .into();
        if folder == "INBOX" {
            page["unread"] = (page["unread"].as_i64().unwrap_or_default() + unread_delta)
                .max(0)
                .into()
        }
        tx.execute(
            "UPDATE pages SET data=? WHERE rowid=?",
            params![page.to_string(), row],
        )
        .map_err(|_| "cache")?;
    }
    tx.commit().map_err(|_| "cache")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn isolates_folders_updates_flags_and_invalidates_reused_uids() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        let mut data =
            json!({"validity":4,"messages":[{"uid":99,"seen":false}],"total":1,"unread":1});
        let m = MessageId {
            folder: "INBOX".into(),
            validity: 4,
            uid: 99,
        };
        store(&db, "INBOX", Filter::All, 0, &data).unwrap();
        store(&db, "INBOX", Filter::Unseen, 0, &data).unwrap();
        store(&db, "Sent", Filter::All, 0, &data).unwrap();
        put(&db, &m, b"body").unwrap();
        assert_eq!(read(&db, &m).unwrap().unwrap(), b"body");
        change(&db, "INBOX", 4, &[99], Some(("seen", true))).unwrap();
        assert_eq!(page(&db, "INBOX", Filter::All, 0).unwrap()["unread"], 0);
        assert_eq!(page(&db, "INBOX", Filter::Unseen, 0).unwrap()["total"], 0);
        assert_eq!(page(&db, "Sent", Filter::All, 0).unwrap()["unread"], 1);
        data["validity"] = json!(5);
        store(&db, "INBOX", Filter::All, 0, &data).unwrap();
        assert!(read(&db, &m).unwrap().is_none());
        assert!(page(&db, "INBOX", Filter::Unseen, 0).unwrap().is_null());
        change(&db, "INBOX", 5, &[99], None).unwrap();
        assert_eq!(page(&db, "INBOX", Filter::All, 0).unwrap()["total"], 0);
    }
}
