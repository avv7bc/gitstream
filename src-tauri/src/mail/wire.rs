//! Команды IMAP, у которых есть ответ с данными.
//!
//! Потоковые методы async-imap (list, uid_search, uid_fetch) при обрыве связи и при
//! отказе сервера заканчиваются успехом с неполным результатом. Синхронизация по
//! такому ответу удалила бы письма из кэша, поэтому здесь результат отдаётся только
//! после явного OK на нашу команду.
use imap_proto::{AttributeValue, MailboxDatum, MessageSection, NameAttribute, Response, SectionPath, Status};

use super::net::{timed, Session, OP_TIMEOUT};
use super::types::{MailError, Res};

async fn run<T>(s: &mut Session, command: &str, mut pick: impl FnMut(&Response<'_>) -> Option<T>) -> Res<Vec<T>> {
    let work = async {
        let id = s.run_command(command).await.map_err(MailError::from)?;
        let mut out = Vec::new();
        loop {
            let r = s.read_response().await.map_err(|e| MailError::from(async_imap::error::Error::from(e)))?;
            let Some(r) = r else {
                return Err(MailError::new("network", "Server closed the connection"));
            };
            match r.parsed() {
                Response::Done { tag, status, outcome } if *tag == id => {
                    return match status {
                        Status::Ok => Ok(out),
                        _ => Err(MailError::new("server", outcome.information.as_deref().unwrap_or("Command rejected").to_string())),
                    };
                }
                Response::Data { status: Status::Bye, .. } => return Err(MailError::new("network", "Server closed the connection")),
                other => out.extend(pick(other)),
            }
        }
    };
    timed(OP_TIMEOUT, work).await
}

pub async fn search(s: &mut Session, query: &str) -> Res<std::collections::HashSet<u32>> {
    let v = run(s, &format!("UID SEARCH {query}"), |r| match r {
        Response::MailboxData(MailboxDatum::Search(ids)) => Some(ids.clone()),
        _ => None,
    })
    .await?;
    if v.is_empty() {
        return Err(MailError::new("server", "Missing SEARCH response"));
    }
    Ok(v.into_iter().flatten().collect())
}

/// SELECT, как и SEARCH, должен завершиться tagged OK. На оборванном потоке
/// потоковый парсер может вернуть частично заполненный Mailbox.
pub async fn select(s: &mut Session, folder: &str, condstore: bool) -> Res<async_imap::types::Mailbox> {
    use imap_proto::ResponseCode;
    if folder.contains(['\r', '\n', '\0']) {
        return Err(MailError::new("input", "Invalid IMAP folder"));
    }
    let quoted = folder.replace('\\', "\\\\").replace('"', "\\\"");
    let suffix = if condstore { " (CONDSTORE)" } else { "" };
    let mut mb = async_imap::types::Mailbox::default();
    let mut exists = None;
    run(s, &format!("SELECT \"{quoted}\"{suffix}"), |r| {
        match r {
            Response::MailboxData(MailboxDatum::Exists(count)) => exists = Some(*count),
            Response::Data { status: Status::Ok, outcome } => match outcome.code.as_ref() {
                Some(ResponseCode::UidValidity(n)) => mb.uid_validity = Some(*n),
                Some(ResponseCode::UidNext(n)) => mb.uid_next = Some(*n),
                Some(ResponseCode::HighestModSeq(n)) => mb.highest_modseq = Some(*n),
                _ => {}
            },
            _ => {}
        }
        None::<()>
    })
    .await?;
    mb.exists = exists.ok_or_else(|| MailError::new("server", "Missing EXISTS"))?;
    if mb.uid_validity.is_none() {
        return Err(MailError::new("server", "Missing UIDVALIDITY"));
    }
    Ok(mb)
}

pub async fn enable_qresync(s: &mut Session) -> Res<bool> {
    let enabled = run(s, "ENABLE QRESYNC", |r| match r {
        Response::Capabilities(caps) if caps.iter().any(|c| matches!(c, imap_proto::Capability::Atom(a) if a.eq_ignore_ascii_case("QRESYNC"))) => Some(()),
        _ => None,
    })
    .await;
    match enabled {
        Ok(v) => Ok(!v.is_empty()),
        Err(e) if e.kind == "server" => Ok(false),
        Err(e) => Err(e),
    }
}

fn has_attachments(body: &imap_proto::BodyStructure<'_>) -> bool {
    use imap_proto::BodyStructure::*;
    let common = match body {
        Basic { .. } | Message { .. } => return true,
        Multipart { common, bodies, .. } => {
            if bodies.iter().any(has_attachments) {
                return true;
            }
            common
        }
        Text { common, .. } => common,
    };
    common
        .disposition
        .as_ref()
        .is_some_and(|d| d.ty.eq_ignore_ascii_case("attachment") || d.params.iter().flatten().any(|(k, _)| k.eq_ignore_ascii_case("filename")))
        || common.ty.params.iter().flatten().any(|(k, _)| k.eq_ignore_ascii_case("name"))
}

#[derive(Default)]
pub struct Item {
    pub deleted: bool,
    pub attachments: Option<bool>,
    pub uid: u32,
    pub unread: bool,
    pub starred: bool,
    pub received: Option<i64>,
    pub size: Option<u32>,
    pub body: Option<Vec<u8>>,
}

fn item(r: &Response<'_>) -> Option<Item> {
    let Response::Fetch(_, attrs) = r else { return None };
    let mut i = Item { unread: true, ..Default::default() };
    for a in attrs {
        match a {
            AttributeValue::Uid(u) => i.uid = *u,
            AttributeValue::Flags(f) => {
                i.deleted = f.iter().any(|x| x.eq_ignore_ascii_case("\\Deleted"));
                i.unread = !f.iter().any(|x| x.eq_ignore_ascii_case("\\Seen"));
                i.starred = f.iter().any(|x| x.eq_ignore_ascii_case("\\Flagged"));
            }
            AttributeValue::BodyStructure(body) => i.attachments = Some(has_attachments(body)),
            AttributeValue::InternalDate(d) => i.received = parse_date(d),
            AttributeValue::Rfc822Size(n) => i.size = Some(*n),
            AttributeValue::BodySection { section: None | Some(SectionPath::Full(MessageSection::Header)), data: Some(d), .. } => i.body = Some(d.to_vec()),
            _ => {}
        }
    }
    // Без UID — это непрошеное уведомление о пометках, а не ответ на запрос.
    (i.uid != 0).then_some(i)
}

pub async fn fetch(s: &mut Session, set: &str, query: &str) -> Res<Vec<Item>> {
    run(s, &format!("UID FETCH {set} {query}"), item).await
}

/// Письма выбранной папки с порядкового номера `first` до конца; в `body` — только Message-ID.
pub async fn message_ids(s: &mut Session, first: u32) -> Res<Vec<Item>> {
    run(s, &format!("FETCH {first}:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"), item).await
}

pub async fn changes(s: &mut Session, since: u64, qresync: bool) -> Res<(Vec<Item>, Vec<std::ops::RangeInclusive<u32>>)> {
    let vanished = if qresync { " VANISHED" } else { "" };
    let mut gone = Vec::new();
    let items = run(s, &format!("UID FETCH 1:* (UID FLAGS) (CHANGEDSINCE {since}{vanished})"), |r| {
        if let Response::Vanished { uids, .. } = r {
            gone.extend_from_slice(uids);
        }
        item(r)
    })
    .await?;
    Ok((items, gone))
}

/// Команда, у которой важен только успех (STORE, EXPUNGE).
pub async fn command(s: &mut Session, text: &str) -> Res<()> {
    run(s, text, |_| None::<()>).await.map(|_| ())
}

pub async fn list(s: &mut Session) -> Res<Vec<super::net::RawFolder>> {
    run(s, "LIST \"\" \"*\"", |r| match r {
        Response::MailboxData(MailboxDatum::List(imap_proto::MailboxListData { name_attributes, delimiter, name })) => Some(super::net::RawFolder {
            path: name.to_string(),
            delimiter: delimiter.as_ref().map(|d| d.to_string()),
            attrs: name_attributes
                .iter()
                .filter_map(|a| {
                    Some(match a {
                        NameAttribute::NoSelect => "noselect",
                        NameAttribute::All => "all",
                        NameAttribute::Archive => "archive",
                        NameAttribute::Drafts => "drafts",
                        NameAttribute::Flagged => "flagged",
                        NameAttribute::Junk => "spam",
                        NameAttribute::Sent => "sent",
                        NameAttribute::Trash => "trash",
                        NameAttribute::Extension(e) if e.eq_ignore_ascii_case("\\NonExistent") => "noselect",
                        _ => return None,
                    })
                })
                .collect(),
        }),
        _ => None,
    })
    .await
}

pub const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// "22-Dec-2026 08:25:09 +0300" → unix-секунды.
pub fn parse_date(s: &str) -> Option<i64> {
    let mut parts = s.split_whitespace();
    let (date, time, zone) = (parts.next()?, parts.next()?, parts.next()?);
    let mut d = date.split('-');
    let day: i64 = d.next()?.parse().ok()?;
    let mon = d.next()?;
    let month = MONTHS.iter().position(|m| m.eq_ignore_ascii_case(mon))? as i64 + 1;
    let year: i64 = d.next()?.parse().ok()?;
    let t: Vec<i64> = time.split(':').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    let [h, m, sec] = t[..] else { return None };
    let z: i64 = zone.parse().ok()?;
    let offset = (z / 100) * 3600 + (z % 100) * 60;
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * 86_400 + h * 3600 + m * 60 + sec - offset)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::net::{connect, login};
    use crate::mail::smtp::tests::account;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// Сервер отвечает заготовкой на вторую команду (первая — LOGIN) и закрывает соединение.
    async fn against(reply: &'static str) -> Session {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut a = account();
        a.imap.port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            let (r, mut w) = s.into_split();
            let mut r = BufReader::new(r);
            w.write_all(b"* OK ready\r\n").await.unwrap();
            for text in ["{tag} OK in\r\n", reply] {
                let mut line = String::new();
                r.read_line(&mut line).await.unwrap();
                let tag = line.split(' ').next().unwrap_or_default().to_string();
                w.write_all(text.replace("{tag}", &tag).as_bytes()).await.unwrap();
            }
        });
        login(connect(&a.imap).await.unwrap(), &a, "p").await.unwrap()
    }

    #[tokio::test]
    async fn complete_reply_is_accepted() {
        let ids = search(&mut against("* SEARCH 1 2 3\r\n{tag} OK done\r\n").await, "ALL").await.unwrap();
        assert_eq!(ids.len(), 3);
        assert!(search(&mut against("* SEARCH\r\n{tag} OK done\r\n").await, "ALL").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn broken_connection_is_never_an_empty_result() {
        for reply in ["", "* SEARCH 1 2\r\n", "* BYE overloaded\r\n"] {
            assert_eq!(search(&mut against(reply).await, "ALL").await.unwrap_err().kind, "network", "{reply:?}");
        }
        let r = list(&mut against("* LIST () \"/\" INBOX\r\n").await).await;
        assert_eq!(r.err().unwrap().kind, "network");
    }

    #[tokio::test]
    async fn partial_select_cannot_advance_a_checkpoint() {
        let reply = "* 0 EXISTS\r\n* OK [UIDNEXT 1] Next\r\n* OK [UIDVALIDITY 999] Valid\r\n";
        let e = select(&mut against(reply).await, "INBOX", false).await.unwrap_err();
        assert_eq!(e.kind, "network");
        assert!(search(&mut against("{tag} OK done\r\n").await, "ALL").await.is_err());
    }

    #[tokio::test]
    async fn refusal_is_never_an_empty_result() {
        for reply in ["{tag} NO try later\r\n", "{tag} BAD what\r\n"] {
            let e = search(&mut against(reply).await, "ALL").await.unwrap_err();
            assert_eq!(e.kind, "server");
        }
    }

    #[test]
    fn dates() {
        assert_eq!(parse_date("22-Dec-2026 14:12:00 +0300"), Some(1_797_937_920));
        assert_eq!(parse_date(" 1-Jan-1970 00:00:00 +0000"), Some(0));
        assert_eq!(parse_date("oops"), None);
    }
}
