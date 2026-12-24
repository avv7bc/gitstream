use super::{json, MailError, Res, Store};
use crate::mail::{
    parse,
    types::{DraftKey, Outgoing, PendingSend, SearchHit},
};
use rusqlite::params;

// Индекс существует только для загруженных тел. Удаление, MOVE и вытеснение
// из офлайн-кэша инвалидируют запись в той же транзакции.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS mail_text(
 account TEXT, folder TEXT, uid INTEGER, body TEXT, names TEXT, PRIMARY KEY(account,folder,uid));
CREATE TRIGGER IF NOT EXISTS text_removed AFTER DELETE ON messages BEGIN
 DELETE FROM mail_text WHERE account=old.account AND folder=old.folder AND uid=old.uid;
END;
CREATE TRIGGER IF NOT EXISTS text_changed AFTER UPDATE OF folder,uid,raw ON messages BEGIN
 DELETE FROM mail_text WHERE account=old.account AND folder=old.folder AND uid=old.uid;
END;
CREATE TABLE IF NOT EXISTS outbox(
 id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, due INTEGER NOT NULL,
 subject TEXT NOT NULL, status TEXT NOT NULL, letter TEXT NOT NULL, draft TEXT);
UPDATE outbox SET status='failed' WHERE status='sending';
";

impl Store {
    pub fn index_batch(&self) -> Res<bool> {
        self.atomic(|st| {
            let mut query = st.db.prepare_cached(
                "SELECT account,folder,uid,raw FROM messages m
                WHERE raw IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mail_text t
                WHERE t.account=m.account AND t.folder=m.folder AND t.uid=m.uid) LIMIT 32",
            )?;
            let mut rows = query.query([])?;
            let mut count = 0;
            while let Some(row) = rows.next()? {
                let (body, names) =
                    parse::searchable(row.get_ref(3)?.as_blob().unwrap_or_default());
                st.db.execute(
                    "INSERT OR REPLACE INTO mail_text VALUES(?1,?2,?3,?4,?5)",
                    params![
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u32>(2)?,
                        body,
                        names
                    ],
                )?;
                count += 1;
            }
            Ok(count == 32)
        })
    }

    pub fn search(&self, terms: &[String]) -> Res<Vec<SearchHit>> {
        let mut q = self.db.prepare_cached(
            "SELECT account,folder,uid,json_group_array(value)
            FROM mail_text, json_each(?1) WHERE CASE WHEN substr(value,1,9)='filename:'
                THEN instr(names,substr(value,10))>0
                ELSE instr(body,value)>0 OR instr(names,value)>0 END
            GROUP BY account,folder,uid",
        )?;
        let rows = q.query_map([json(&terms)], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, super::from_json(r.get(3)?)))
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn enqueue(&self, o: &Outgoing, due: i64, draft: Option<DraftKey>) -> Res<i64> {
        self.db.execute("INSERT INTO outbox(account,due,subject,status,letter,draft) VALUES(?1,?2,?3,'waiting',?4,?5)",
            params![o.account,due,o.subject,json(o),draft.as_ref().map(json)])?;
        Ok(self.db.last_insert_rowid())
    }

    pub fn outbox(&self) -> Res<Vec<PendingSend>> {
        let mut q = self.db.prepare_cached(
            "SELECT id,account,subject,due,status,draft FROM outbox ORDER BY due,id",
        )?;
        let rows = q.query_map([], |r| {
            Ok(PendingSend {
                id: r.get(0)?,
                account: r.get(1)?,
                subject: r.get(2)?,
                due: r.get(3)?,
                status: r.get(4)?,
                draft: r
                    .get::<_, Option<String>>(5)?
                    .and_then(|d| serde_json::from_str(&d).ok()),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn queued(&self, id: i64) -> Res<Outgoing> {
        let data: String =
            self.db
                .query_row("SELECT letter FROM outbox WHERE id=?1", [id], |r| r.get(0))?;
        serde_json::from_str(&data).map_err(|_| MailError::new("input", "Invalid outbox data"))
    }

    pub fn pause_send(&self, id: i64) -> Res<()> {
        if self.db.execute(
            "UPDATE outbox SET status='paused' WHERE id=?1 AND status='waiting'",
            [id],
        )? != 1
        {
            return Err(MailError::new("input", "Message is not waiting"));
        }
        Ok(())
    }

    pub fn cancel_send(&self, id: i64) -> Res<Outgoing> {
        self.atomic(|s| {
            let o = s.queued(id)?;
            if s.db
                .execute("DELETE FROM outbox WHERE id=?1 AND status!='sending'", [id])?
                != 1
            {
                return Err(MailError::new("input", "Already sending"));
            }
            Ok(o)
        })
    }

    // Сначала фиксируем попытку на диске. При обрыве SMTP повторять отправку автоматически нельзя.
    pub fn claim(&self, id: i64, now: i64) -> Res<Outgoing> {
        self.atomic(|s| {
            if s.db.execute(
                "UPDATE outbox SET status='sending' WHERE id=?1 AND due<=?2 AND status='waiting'",
                [id, now],
            )? != 1
            {
                return Err(MailError::new("input", "Message is not due"));
            }
            let o = s.queued(id)?;
            if !o.files.is_empty() {
                return Err(MailError::new("input", "Missing attachment snapshot"));
            }
            Ok(o)
        })
    }

    pub fn finish_delivery(&self, id: i64, sent: bool) -> Res<()> {
        self.db.execute(
            if sent {
                "DELETE FROM outbox WHERE id=?1 AND status='sending'"
            } else {
                "UPDATE outbox SET status='failed' WHERE id=?1 AND status='sending'"
            },
            [id],
        )?;
        Ok(())
    }
}
#[cfg(test)]
mod workflow_tests {
    use super::super::{Folder, Meta};
    use super::*;
    use crate::mail::smtp;
    use crate::mail::smtp::tests::{account, letter};

    #[test]
    fn search_mime_text_and_filename_follow_move_and_eviction() {
        let mut st = Store::memory();
        st.set_folders(
            "a",
            &["INBOX", "Archive"].map(|p| Folder {
                path: p.into(),
                name: p.into(),
                role: "inbox".into(),
            }),
        )
        .unwrap();
        let data = "Subject: Test\r\nContent-Type: multipart/mixed; boundary=z\r\n\r\n--z\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nБИЛЕТ\r\n--z\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=Plan.pdf\r\n\r\nPDF\r\n--z--\r\n".as_bytes();
        st.insert(
            "a",
            "INBOX",
            1,
            &Meta::default(),
            0,
            false,
            false,
            Some(data),
            None,
        )
        .unwrap();
        let terms = vec!["билет".to_string(), "filename:plan.pdf".to_string()];
        let query = |s: &Store| {
            while s.index_batch().unwrap() {}
            s.search(&terms).unwrap()
        };
        assert_eq!(
            query(&st),
            vec![("a".to_string(), "INBOX".to_string(), 1, terms.clone())]
        );
        st.relocate("a", "INBOX", 1, "Archive", 8).unwrap();
        assert_eq!(query(&st)[0].2, 8);
        st.cache_limit = 0;
        st.trim_cache().unwrap();
        assert!(query(&st).is_empty());
    }

    #[test]
    fn reopening_keeps_waiting_and_paused_mail_and_stops_interrupted_sends() {
        let path = std::env::temp_dir().join(format!("gitstream-outbox-{}.db", std::process::id()));
        let st = Store::open(&path).unwrap();
        let o = letter();
        let waiting = st.enqueue(&o, 200, None).unwrap();
        let paused = st.enqueue(&o, 200, None).unwrap();
        let interrupted = st.enqueue(&o, 200, None).unwrap();
        st.pause_send(paused).unwrap();
        st.claim(interrupted, 200).unwrap();
        assert!(st.pause_send(interrupted).is_err());
        drop(st);

        let st = Store::open(&path).unwrap();
        let items = st.outbox().unwrap();
        assert_eq!(
            items.iter().map(|m| m.status.as_str()).collect::<Vec<_>>(),
            ["waiting", "paused", "failed"]
        );
        assert!(st.claim(paused, 300).is_err());
        assert_eq!(st.cancel_send(paused).unwrap().bcc, o.bcc);
        assert!(st.claim(interrupted, 300).is_err());
        assert!(st.claim(waiting, 300).is_ok());
        drop(st);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn queued_letter_is_frozen_cancelable_and_never_automatically_retried() {
        let st = Store::memory();
        let path = std::env::temp_dir().join(format!("gitstream-test-{}.txt", std::process::id()));
        std::fs::write(&path, "original").unwrap();
        let mut o = letter();
        o.files.push(path.to_string_lossy().to_string());
        smtp::freeze_files(&mut o).unwrap();
        std::fs::remove_file(path).unwrap();
        let id = st.enqueue(&o, 200, None).unwrap();
        assert!(st.claim(id, 199).is_err());
        let saved = st.cancel_send(id).unwrap();
        assert_eq!(saved.bcc, o.bcc);
        let raw = smtp::build(&account(), &saved, false).unwrap().formatted();
        assert_eq!(
            crate::mail::parse::attachment(&raw, 0).unwrap().1,
            b"original"
        );
        assert!(st.claim(id, 201).is_err());
        let id = st.enqueue(&o, 200, None).unwrap();
        st.claim(id, 200).unwrap();
        assert!(st.claim(id, 201).is_err());
        assert!(st.cancel_send(id).is_err());
        st.finish_delivery(id, false).unwrap();
        assert!(st.claim(id, 202).is_err());
        assert_eq!(st.outbox().unwrap().len(), 1);
        st.remove_account("a").unwrap();
        assert!(st.outbox().unwrap().is_empty());
    }
}
