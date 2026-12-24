//! Сборка и отправка писем.
use std::time::Duration;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use super::types::AttachedFile;

use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, Message, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{Address, AsyncSmtpTransport, AsyncTransport, Tokio1Executor};

use super::net::check_server;
use super::types::{Account, Auth, MailError, Outgoing, Person, Res, Security};

const MAX_FILES: u64 = 25 * 1024 * 1024;

fn mailbox(p: &Person) -> Res<Mailbox> {
    let addr: Address = p.email.trim().parse().map_err(|_| MailError::new("input", format!("Bad address: {}", p.email)))?;
    let name = p.name.trim();
    Ok(Mailbox::new((!name.is_empty()).then(|| name.to_string()), addr))
}

fn mime_of(name: &str) -> ContentType {
    let ext = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    let t = match ext.as_str() {
        "patch" | "diff" => "text/x-patch; charset=utf-8",
        "txt" | "log" | "md" => "text/plain; charset=utf-8",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    };
    ContentType::parse(t).unwrap_or(ContentType::TEXT_PLAIN)
}

fn new_id(email: &str) -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::getrandom(&mut b);
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("<{hex}@{}>", email.rsplit('@').next().unwrap_or("localhost"))
}

/// `draft` — черновик: получателей может не быть.
pub fn build(account: &Account, o: &Outgoing, draft: bool) -> Res<Message> {
    let me = Person { name: account.sender.clone(), email: account.email.clone() };
    let mut b = Message::builder().from(mailbox(&me)?).subject(o.subject.replace(['\r', '\n'], " ")).message_id(Some(new_id(&account.email)));
    // Неполный адрес в черновике — не повод его потерять.
    let pick = |l: &[Person]| -> Res<Vec<Mailbox>> {
        if draft { Ok(l.iter().filter_map(|p| mailbox(p).ok()).collect()) } else { l.iter().map(mailbox).collect() }
    };
    let (to, cc, bcc) = (pick(&o.to)?, pick(&o.cc)?, pick(&o.bcc)?);
    if !draft && to.is_empty() && cc.is_empty() && bcc.is_empty() {
        return Err(MailError::new("input", "Add a recipient"));
    }
    let empty = to.is_empty() && cc.is_empty() && bcc.is_empty();
    for m in to { b = b.to(m); }
    for m in cc { b = b.cc(m); }
    for m in bcc { b = b.bcc(m); }
    if draft { b = b.keep_bcc(); }
    if empty {
        // lettre требует конверт с получателем, а черновик никуда не уходит.
        let a = mailbox(&me)?.email;
        b = b.envelope(lettre::address::Envelope::new(Some(a.clone()), vec![a]).map_err(|e| MailError::new("input", e.to_string()))?);
    }
    let bracket = |id: &str| format!("<{}>", id.trim_matches(['<', '>', '\r', '\n', ' ']));
    if let Some(id) = &o.in_reply_to {
        b = b.in_reply_to(bracket(id));
    }
    if !o.references.is_empty() {
        b = b.references(o.references.iter().map(|r| bracket(r)).collect::<Vec<_>>().join(" "));
    }
    let text = MultiPart::alternative()
        .singlepart(SinglePart::plain(o.text.clone()))
        .singlepart(SinglePart::html(o.html.clone()));
    let err = |e: lettre::error::Error| MailError::new("input", e.to_string());
    if o.files.is_empty() && o.attached.is_empty() {
        return b.multipart(text).map_err(err);
    }
    let mut mixed = MultiPart::mixed().multipart(text);
    for (name, data) in file_bytes(o)? {
        mixed = mixed.singlepart(Attachment::new(name.clone()).body(data, mime_of(&name)));
    }
    b.multipart(mixed).map_err(err)
}

fn file_bytes(o: &Outgoing) -> Res<Vec<(String, Vec<u8>)>> {
    let mut remaining = MAX_FILES;
    let mut result = Vec::new();
    let large = || MailError::new("input", "Attachments are larger than 25 MB");
    for file in &o.attached {
        if file.data.len() as u64 > 4 * remaining.div_ceil(3) { return Err(large()); }
        let bytes = STANDARD.decode(&file.data).map_err(|_| MailError::new("input", "Invalid attachment"))?;
        remaining = remaining.checked_sub(bytes.len() as u64).ok_or_else(large)?;
        result.push((super::parse::safe_name(&file.name), bytes));
    }
    for path in &o.files {
        use std::io::Read;
        let p = std::path::Path::new(path);
        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let err = |e| MailError::new("input", format!("{name}: {e}"));
        let file = std::fs::File::open(p).map_err(err)?;
        if !file.metadata().map_err(err)?.is_file() { return Err(MailError::new("input", "Not a file")); }
        let mut data = Vec::new();
        file.take(remaining + 1).read_to_end(&mut data).map_err(err)?;
        remaining = remaining.checked_sub(data.len() as u64).ok_or_else(large)?;
        result.push((name, data));
    }
    Ok(result)
}

// Отложенная отправка не должна зависеть от будущего содержимого файла на диске.
pub fn freeze_files(o: &mut Outgoing) -> Res<()> {
    o.attached = file_bytes(o)?.into_iter().map(|(name, bytes)| AttachedFile { name, data: STANDARD.encode(bytes) }).collect();
    o.files.clear();
    Ok(())
}

fn transport(account: &Account, secret: &str) -> Res<AsyncSmtpTransport<Tokio1Executor>> {
    let s = &account.smtp;
    check_server(s)?;
    let params = || TlsParameters::new(s.host.clone()).map_err(|e| MailError::new("tls", e.to_string()));
    let tls = match s.security {
        Security::Tls => Tls::Wrapper(params()?),
        Security::Starttls => Tls::Required(params()?),
        Security::None => Tls::None,
    };
    let mut builder = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&s.host)
        .port(s.port)
        .tls(tls)
        .credentials(Credentials::new(account.login_name().to_string(), secret.to_string()))
        .timeout(Some(Duration::from_secs(30)));
    if account.auth == Auth::Google {
        super::google::check_account(account)?;
        builder = builder.authentication(vec![Mechanism::Xoauth2]);
    }
    Ok(builder.build())
}

fn smtp_err(account: &Account, e: lettre::transport::smtp::Error) -> MailError {
    let mut text = e.to_string();
    let mut src = std::error::Error::source(&e);
    while let Some(s) = src {
        text = format!("{text}: {s}");
        src = s.source();
    }
    let auth = e.status().is_some_and(|c| [530, 534, 535].contains(&u16::from(c)));
    if auth && account.auth == Auth::Google {
        return MailError::new("oauth", "Gmail · SMTP XOAUTH2");
    }
    let kind = if auth { "auth" } else if e.is_timeout() { "timeout" } else if e.is_tls() { "tls" } else if e.is_permanent() || e.is_transient() { "server" } else { "network" };
    MailError::new(kind, text)
}

/// Подключение и вход без отправки письма.
pub async fn probe(account: &Account, secret: &str) -> Res<()> {
    match transport(account, secret)?.test_connection().await {
        Ok(true) => Ok(()),
        Ok(false) => Err(MailError::new("server", "SMTP server rejected the connection")),
        Err(e) => Err(smtp_err(account, e)),
    }
}

pub async fn send(account: &Account, secret: &str, m: Message) -> Res<()> {
    transport(account, secret)?.send(m).await.map(|_| ()).map_err(|e| smtp_err(account, e))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::mail::types::Server;

    pub fn account() -> Account {
        let s = |port| Server { host: "127.0.0.1".into(), port, security: Security::None };
        Account { auth: Auth::Password, id: "a".into(), name: "Work".into(), email: "alex@acme.io".into(), login: String::new(), sender: "Алекс".into(), provider: "imap".into(), color: 1, imap: s(143), smtp: s(25), days: 90, inherit_days: None, notify: true, signature: String::new() }
    }
    pub fn letter() -> Outgoing {
        Outgoing { account: "a".into(), to: vec![Person { name: "Марина".into(), email: "m@acme.io".into() }], cc: vec![], bcc: vec![Person { name: String::new(), email: "secret@acme.io".into() }], subject: "Привет".into(), text: "Текст".into(), html: "<p>Текст</p>".into(), in_reply_to: Some("a1@acme.io".into()), references: vec!["r@acme.io".into(), "a1@acme.io".into()], files: vec![], attached: vec![] }
    }

    #[test]
    fn letter_survives_a_round_trip() {
        let raw = build(&account(), &letter(), false).unwrap().formatted();
        let m = crate::mail::parse::meta(&raw);
        assert_eq!((m.subject.as_str(), m.from.name.as_str(), m.to[0].name.as_str()), ("Привет", "Алекс", "Марина"));
        assert_eq!(m.references, ["r@acme.io", "a1@acme.io"]);
        assert_eq!(m.snippet, "Текст");
        assert!(m.message_id.ends_with("@acme.io"));
        assert!(!String::from_utf8_lossy(&raw).contains("secret@acme.io"), "Bcc must stay hidden");
    }

    #[test]
    fn only_drafts_retain_hidden_recipients() {
        let o = letter();
        let draft = build(&account(), &o, true).unwrap().formatted();
        assert_eq!(super::super::parse::body(&draft, false).bcc, o.bcc);
        assert!(!String::from_utf8_lossy(&build(&account(), &o, false).unwrap().formatted()).contains("secret@acme.io"));
    }

    #[test]
    fn headers_cannot_be_injected() {
        let mut o = letter();
        o.subject = "Hi\r\nBcc: x@evil.io".into();
        o.in_reply_to = Some("a>\r\nX-Evil: 1".into());
        let raw = String::from_utf8(build(&account(), &o, false).unwrap().formatted()).unwrap();
        assert!(!raw.lines().any(|l| l.starts_with("Bcc:") || l.starts_with("X-Evil")), "{raw}");
    }

    #[test]
    fn recipients_are_required_only_for_sending() {
        let mut o = letter();
        o.bcc.clear();
        o.to = vec![Person { name: String::new(), email: "недописанный".into() }];
        assert_eq!(build(&account(), &o, false).unwrap_err().kind, "input");
        assert!(build(&account(), &o, true).is_ok());
        o.to.clear();
        assert_eq!(build(&account(), &o, false).unwrap_err().kind, "input");
    }
}
