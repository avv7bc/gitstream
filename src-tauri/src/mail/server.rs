use super::{mime, Client, Credentials, Filter, MessageId, Result};
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use imap::types::Flag;
use imap_proto::NameAttribute;
use serde_json::{json, Value};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

const PAGE: u32 = 75;
const MAX_SIZE: usize = 25 * 1024 * 1024;

pub fn login(c: &Credentials) -> Result<Client> {
    if c.port == 0
        || c.host.is_empty()
        || c.host.contains(['/', ':', ' '])
        || c.username.is_empty()
        || c.password.is_empty()
    {
        return Err("invalid");
    }
    let tcp = (c.host.as_str(), c.port)
        .to_socket_addrs()
        .map_err(|_| "network")?
        .take(6)
        .find_map(|addr| TcpStream::connect_timeout(&addr, Duration::from_secs(8)).ok())
        .ok_or("network")?;
    let timeout = Some(Duration::from_secs(25));
    tcp.set_read_timeout(timeout).map_err(|_| "network")?;
    tcp.set_write_timeout(timeout).map_err(|_| "network")?;
    let tls = native_tls::TlsConnector::new()
        .map_err(|_| "tls")?
        .connect(&c.host, tcp)
        .map_err(|_| "tls")?;
    let mut conn = imap::Client::new(tls);
    conn.read_greeting().map_err(|_| "network")?;
    conn.login(&c.username, &c.password).map_err(|_| "auth")
}

// RFC 3501 modified UTF-7 is for display only. Send the original name back to IMAP.
fn decode(name: &str) -> String {
    let mut out = String::new();
    let mut tail = name;
    while let Some((prefix, rest)) = tail.split_once('&') {
        out.push_str(prefix);
        let Some((code, suffix)) = rest.split_once('-') else {
            return name.into();
        };
        if code.is_empty() {
            out.push('&')
        } else {
            let Ok(bytes) = STANDARD_NO_PAD.decode(code.replace(',', "/")) else {
                return name.into();
            };
            if bytes.len() % 2 != 0 {
                return name.into();
            }
            let words = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_be_bytes([p[0], p[1]]))
                .collect::<Vec<_>>();
            out.push_str(&String::from_utf16_lossy(&words));
        }
        tail = suffix;
    }
    out + tail
}

fn role(name: &str, attrs: &[NameAttribute<'_>]) -> &'static str {
    use NameAttribute::*;
    for a in attrs {
        match a {
            Sent => return "sent",
            Drafts => return "drafts",
            Trash => return "trash",
            Archive => return "archive",
            Junk => return "spam",
            All => return "all",
            _ => (),
        }
    }
    match name.to_lowercase().as_str() {
        "sent" | "sent items" | "отправленные" => "sent",
        "trash" | "deleted items" | "корзина" => "trash",
        "junk" | "spam" | "спам" => "spam",
        "archive" | "архив" => "archive",
        "drafts" | "черновики" => "drafts",
        _ => "folder",
    }
}

fn sequence(total: u32, page: u32) -> Option<(u32, u32)> {
    let end = total.checked_sub(page.checked_mul(PAGE)?)?;
    (end > 0).then(|| (end.saturating_sub(PAGE - 1).max(1), end))
}

fn search_query(filter: Filter, text: &str) -> Result<String> {
    // uid_search expects a complete raw IMAP expression.
    if text.len() > 1024 || text.chars().any(char::is_control) {
        return Err("invalid");
    }
    let condition = match filter {
        Filter::All => "ALL",
        Filter::Starred => "FLAGGED",
        Filter::Unseen => "UNSEEN",
    };
    if text.is_empty() {
        return Ok(condition.into());
    }
    let escaped = text.replace('\\', "\\\\").replace('"', "\\\"");
    Ok(format!("CHARSET UTF-8 {condition} TEXT \"{escaped}\""))
}

pub fn sync(
    s: &mut imap::Session<impl std::io::Read + std::io::Write>,
    folder: &str,
    filter: Filter,
    page: u32,
    search: &str,
) -> Result<Value> {
    let list = s.list(None, Some("*")).map_err(|_| "mailbox")?;
    let mut folders = vec![json!({"id":"INBOX","name":"Inbox","role":"inbox"})];
    for item in list.iter() {
        if item.attributes().contains(&NameAttribute::NoSelect)
            || item.name().eq_ignore_ascii_case("INBOX")
        {
            continue;
        }
        let name = decode(item.name());
        folders.push(json!({"id":item.name(),"name":name,"role":role(&name,item.attributes())}));
    }
    let status = s
        .status("INBOX", "(UNSEEN MESSAGES UIDNEXT)")
        .map_err(|_| "mailbox")?;
    let info = s.examine(folder).map_err(|_| "mailbox")?;
    let validity = info.uid_validity.ok_or("stale")?;
    let mut messages = vec![];
    let fields =
        "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER]<0.32768> BODY.PEEK[TEXT]<0.1024>)";
    let (total, fetches) = if filter == Filter::All && search.is_empty() {
        let fetched = sequence(info.exists, page)
            .map(|(start, end)| s.fetch(format!("{start}:{end}"), fields));
        (info.exists, fetched)
    } else {
        let mut ids = s
            .uid_search(search_query(filter, search)?)
            .map_err(|_| {
                if search.is_empty() {
                    "mailbox"
                } else {
                    "search"
                }
            })?
            .into_iter()
            .collect::<Vec<_>>();
        ids.sort_unstable();
        let total = ids.len() as u32;
        let fetched = sequence(total, page).map(|(start, end)| {
            s.uid_fetch(uid_set(&ids[start as usize - 1..end as usize]), fields)
        });
        (total, fetched)
    };
    if let Some(fetches) = fetches {
        for f in fetches.map_err(|_| "mailbox")?.iter() {
            let (Some(uid), Some(raw)) = (f.uid, f.header()) else {
                continue;
            };
            let mut item = mime::header(raw, f.text().unwrap_or_default());
            if item["date"].is_null() {
                item["date"] = json!(f.internal_date().map(|d| d.timestamp()))
            }
            item["uid"] = json!(uid);
            item["seen"] = json!(f.flags().contains(&Flag::Seen));
            item["starred"] = json!(f.flags().contains(&Flag::Flagged));
            messages.push(item);
        }
    }
    messages.sort_by_key(|m| std::cmp::Reverse(m["uid"].as_u64()));
    Ok(
        json!({"folders":folders,"messages":messages,"validity":validity,"total":total,"more":(page as u64+1)*u64::from(PAGE)<u64::from(total),"unread":status.unseen.unwrap_or(0),"next":status.uid_next}),
    )
}

fn verify(actual: Option<u32>, expected: u32) -> Result<()> {
    if expected == 0 || actual != Some(expected) {
        Err("stale")
    } else {
        Ok(())
    }
}

pub fn download(
    s: &mut imap::Session<impl std::io::Read + std::io::Write>,
    m: &MessageId,
) -> Result<Vec<u8>> {
    verify(
        s.examine(&m.folder).map_err(|_| "mailbox")?.uid_validity,
        m.validity,
    )?;
    let raw = s
        .uid_fetch(
            m.uid.to_string(),
            format!("(UID RFC822.SIZE BODY.PEEK[]<0.{}>)", MAX_SIZE + 1),
        )
        .map_err(|_| "network")?;
    let f = raw.iter().find(|f| f.uid == Some(m.uid)).ok_or("stale")?;
    let body = f.body().ok_or("parse")?;
    if body.len() > MAX_SIZE || f.size.unwrap_or_default() as usize > MAX_SIZE {
        return Err("large");
    }
    Ok(body.to_vec())
}

fn uid_set(ids: &[u32]) -> String {
    ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

pub fn flag(
    s: &mut imap::Session<impl std::io::Read + std::io::Write>,
    folder: &str,
    validity: u32,
    uids: &[u32],
    flag: &str,
    value: bool,
) -> Result<()> {
    if uids.is_empty() || uids.len() > PAGE as usize || uids.contains(&0) {
        return Err("invalid");
    }
    verify(
        s.select(folder).map_err(|_| "mailbox")?.uid_validity,
        validity,
    )?;
    let op = if value { '+' } else { '-' };
    s.uid_store(uid_set(uids), format!("{op}FLAGS.SILENT ({flag})"))
        .map_err(|_| "update")?;
    Ok(())
}

pub fn move_to(
    s: &mut imap::Session<impl std::io::Read + std::io::Write>,
    m: &MessageId,
    destination: &str,
) -> Result<()> {
    if destination == m.folder || destination.is_empty() {
        return Err("invalid");
    }
    verify(
        s.select(&m.folder).map_err(|_| "mailbox")?.uid_validity,
        m.validity,
    )?;
    // No blanket EXPUNGE fallback: it would also delete mail marked by other clients.
    s.uid_mv(m.uid.to_string(), destination).map_err(|_| "move")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read, Write};

    #[test]
    fn quotes_search_text_and_rejects_line_breaks() {
        assert_eq!(search_query(Filter::All, "a\r\nb"), Err("invalid"));
        assert_eq!(
            search_query(Filter::Unseen, r#"Тест "abc" \x"#).unwrap(),
            r#"CHARSET UTF-8 UNSEEN TEXT "Тест \"abc\" \\x""#
        );
    }

    #[test]
    fn folders_and_pages() {
        assert_eq!(decode("A&-B/&ZeVnLIqe-"), "A&B/日本語");
        assert_eq!(sequence(76, 0), Some((2, 76)));
        assert_eq!(sequence(76, 1), Some((1, 1)));
        assert_eq!(sequence(76, 2), None);
        assert_eq!(sequence(0, 0), None);
        assert_eq!(sequence(12, u32::MAX), None);
        assert_eq!(verify(None, 42), Err("stale"));
        assert_eq!(verify(Some(2), 42), Err("stale"));
    }

    #[derive(Debug)]
    struct Stream<'a> {
        replies: Cursor<Vec<u8>>,
        sent: &'a mut Vec<u8>,
    }
    impl Read for Stream<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.replies.read(buf)
        }
    }
    impl Write for Stream<'_> {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.sent.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn imap_conversation_reads_without_implicit_flags_and_moves_by_uid() {
        let header = "From: Alice <alice@example.org>\r\nSubject: =?utf-8?B?0KLQtdGB0YI=?=\r\n\r\n";
        let raw = format!("{header}Hello");
        let select = "* 1 EXISTS\r\n* OK [UIDVALIDITY 25] Valid\r\n";
        let replies=format!("* OK Ready\r\na1 OK LOGIN\r\n\
        * LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n\
        * LIST (\\Trash) \"/\" \"Trash\"\r\na2 OK LIST\r\n\
        * STATUS INBOX (UNSEEN 1 MESSAGES 1 UIDNEXT 92)\r\na3 OK STATUS\r\n\
        {select}a4 OK EXAMINE\r\n\
        * 1 FETCH (UID 91 FLAGS () RFC822.SIZE {size} BODY[HEADER]<0> {{{hlen}}}\r\n{header} BODY[TEXT]<0> {{5}}\r\nHello)\r\na5 OK FETCH\r\n\
        {select}a6 OK EXAMINE\r\n\
        * 1 FETCH (UID 91 RFC822.SIZE {size} BODY[]<0> {{{size}}}\r\n{raw})\r\na7 OK FETCH\r\n\
        {select}a8 OK SELECT\r\na9 OK STORE\r\n\
        {select}a10 OK SELECT\r\na11 OK MOVE\r\n\
        {select}a12 OK SELECT\r\n",size=raw.len(),hlen=header.len());
        let mut sent = vec![];
        let mut client = imap::Client::new(Stream {
            replies: Cursor::new(replies.into_bytes()),
            sent: &mut sent,
        });
        client.read_greeting().unwrap();
        let mut session = client.login("demo", "example").unwrap();
        let page = sync(&mut session, "INBOX", Filter::All, 0, "").unwrap();
        assert_eq!(page["folders"][1]["role"], "trash");
        assert_eq!(page["unread"], 1);
        assert_eq!(page["messages"][0]["uid"], 91);
        assert_eq!(page["messages"][0]["subject"], "Тест");
        assert_eq!(page["messages"][0]["preview"], "Hello");
        let m = MessageId {
            folder: "INBOX".into(),
            validity: 25,
            uid: 91,
        };
        assert_eq!(download(&mut session, &m).unwrap(), raw.as_bytes());
        flag(&mut session, "INBOX", 25, &[91], "\\Seen", true).unwrap();
        move_to(&mut session, &m, "Trash").unwrap();
        assert_eq!(
            flag(&mut session, "INBOX", 99, &[91], "\\Seen", false),
            Err("stale")
        );
        drop(session);
        let sent = String::from_utf8(sent).unwrap();
        assert!(sent.contains("UID FETCH 91 (UID RFC822.SIZE BODY.PEEK[]"));
        assert!(sent.contains("UID STORE 91 +FLAGS.SILENT (\\Seen)"));
        assert!(sent.contains("UID MOVE 91 \"Trash\""));
        assert!(!sent.contains("EXPUNGE"));
        assert!(!sent.contains("-FLAGS"));
    }
}
