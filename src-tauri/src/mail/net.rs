//! Соединения IMAP: TLS через rustls, вход, список папок.
use std::fmt::Debug;
use std::future::Future;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

use super::types::{Account, Auth, Folder, MailError, Res, Security, Server};
use super::utf7;

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + Debug> Io for T {}
pub type Session = async_imap::Session<Box<dyn Io>>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub const OP_TIMEOUT: Duration = Duration::from_secs(60);

pub async fn timed<T, E: Into<MailError>>(limit: Duration, f: impl Future<Output = Result<T, E>>) -> Res<T> {
    match tokio::time::timeout(limit, f).await {
        Ok(r) => r.map_err(Into::into),
        Err(_) => Err(MailError::new("timeout", format!("No response in {} s", limit.as_secs()))),
    }
}

/// Сертификаты системы (в том числе корпоративные); если их нет — список Mozilla.
static TLS: LazyLock<Arc<rustls::ClientConfig>> = LazyLock::new(|| {
    let mut roots = rustls::RootCertStore::empty();
    for c in rustls_native_certs::load_native_certs().certs {
        let _ = roots.add(c);
    }
    if roots.is_empty() {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring supports default TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(cfg)
});

pub fn is_loopback(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Пароль открытым текстом по сети не отправляем.
pub fn check_server(s: &Server) -> Res<()> {
    if s.host.trim().is_empty() || s.host.contains(char::is_whitespace) || s.port == 0 {
        return Err(MailError::new("input", "Server address is not valid"));
    }
    if s.security == Security::None && !is_loopback(&s.host) {
        return Err(MailError::new("input", "A connection without encryption is allowed only to this computer"));
    }
    Ok(())
}

async fn tls(host: &str, tcp: TcpStream) -> Res<Box<dyn Io>> {
    let name = rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|_| MailError::new("input", format!("Bad server name: {host}")))?;
    let s = tokio::time::timeout(CONNECT_TIMEOUT, TlsConnector::from(TLS.clone()).connect(name, tcp))
        .await
        .map_err(|_| MailError::new("timeout", "TLS handshake timed out"))?
        .map_err(|e| MailError::new("tls", format!("{host}: {e}")))?;
    Ok(Box::new(s))
}

type Client = async_imap::Client<Box<dyn Io>>;

async fn greeting(c: &mut Client) -> Res<()> {
    match timed(CONNECT_TIMEOUT, c.read_response()).await? {
        Some(_) => Ok(()),
        None => Err(MailError::new("network", "Server closed the connection")),
    }
}

pub async fn connect(s: &Server) -> Res<Client> {
    check_server(s)?;
    let tcp = timed(CONNECT_TIMEOUT, TcpStream::connect((s.host.as_str(), s.port)))
        .await
        .map_err(|e| MailError::new(e.kind, format!("{}:{}: {}", s.host, s.port, e.message)))?;
    let _ = tcp.set_nodelay(true);
    match s.security {
        Security::Tls => {
            let mut c = Client::new(tls(&s.host, tcp).await?);
            greeting(&mut c).await?;
            Ok(c)
        }
        Security::None => {
            let mut c = Client::new(Box::new(tcp) as Box<dyn Io>);
            greeting(&mut c).await?;
            Ok(c)
        }
        Security::Starttls => {
            let mut c = async_imap::Client::new(tcp);
            timed(CONNECT_TIMEOUT, c.read_response()).await?;
            timed(CONNECT_TIMEOUT, c.run_command_and_check_ok("STARTTLS", None))
                .await
                .map_err(|e| MailError::new("tls", format!("STARTTLS: {e}")))?;
            // Всё, что сервер прислал до шифрования, отбрасывается вместе со старым клиентом.
            Ok(Client::new(tls(&s.host, c.into_inner()).await?))
        }
    }
}

struct Xoauth2(String);

impl async_imap::Authenticator for Xoauth2 {
    type Response = String;
    fn process(&mut self, _: &[u8]) -> String {
        // На второй challenge (ошибка Gmail) отвечаем пустой строкой.
        std::mem::take(&mut self.0)
    }
}

pub async fn login(c: Client, account: &Account, secret: &str) -> Res<Session> {
    let result = if account.auth == Auth::Google {
        super::google::check_account(account)?;
        let auth = Xoauth2(format!("user={}\x01auth=Bearer {secret}\x01\x01", account.email));
        tokio::time::timeout(CONNECT_TIMEOUT, c.authenticate("XOAUTH2", auth)).await
    } else {
        tokio::time::timeout(CONNECT_TIMEOUT, c.login(account.login_name(), secret)).await
    };
    match result {
        Err(_) => Err(MailError::new("timeout", "Login timed out")),
        Ok(Ok(s)) => Ok(s),
        Ok(Err((e, _))) => {
            let e = MailError::from(e);
            if account.auth == Auth::Google && e.kind == "server" {
                return Err(MailError::new("oauth", "Gmail · IMAP XOAUTH2"));
            }
            // «NO» и «BAD» на LOGIN — отказ во входе; обрыв связи остаётся сетевой ошибкой.
            Err(if e.kind == "server" { MailError::new("auth", e.message) } else { e })
        }
    }
}

fn role_by_name(name: &str) -> Option<&'static str> {
    let last = name.rsplit(['/', '.']).next().unwrap_or(name).trim().to_lowercase();
    Some(match last.as_str() {
        "sent" | "sent items" | "sent messages" | "sent mail" | "отправленные" => "sent",
        "drafts" | "draft" | "черновики" => "drafts",
        "archive" | "archives" | "архив" => "archive",
        "spam" | "junk" | "junk e-mail" | "junk email" | "bulk mail" | "спам" => "spam",
        "trash" | "deleted" | "deleted items" | "deleted messages" | "корзина" | "удаленные" | "удалённые" => "trash",
        _ => return None,
    })
}

pub struct RawFolder {
    pub path: String,
    pub delimiter: Option<String>,
    pub attrs: Vec<&'static str>,
}

/// Роли: сначала по меткам сервера (SPECIAL-USE), затем по имени. Каждая роль — у одной папки.
pub fn assign_roles(raw: Vec<RawFolder>) -> Vec<Folder> {
    let mut out: Vec<Folder> = Vec::new();
    let has_archive = raw.iter().any(|f| f.attrs.contains(&"archive"));
    for f in &raw {
        if f.attrs.contains(&"noselect") || f.attrs.contains(&"flagged") {
            continue;
        }
        let name = utf7::decode(&f.path);
        let by_attr = ["sent", "drafts", "spam", "trash", "archive"].into_iter().find(|r| f.attrs.contains(r));
        let role = if f.path.eq_ignore_ascii_case("INBOX") {
            Some("inbox")
        } else if by_attr.is_some() {
            by_attr
        } else if f.attrs.contains(&"all") {
            // Gmail: «Вся почта» и есть архив
            (!has_archive).then_some("archive")
        } else {
            None
        };
        let short = match &f.delimiter {
            Some(d) if !d.is_empty() => name.strip_prefix(&format!("INBOX{d}")).unwrap_or(&name).to_string(),
            _ => name,
        };
        out.push(Folder { path: f.path.clone(), name: short, role: role.unwrap_or("custom").into() });
    }
    for i in 0..out.len() {
        if out[i].role != "custom" {
            continue;
        }
        if let Some(r) = role_by_name(&out[i].name) {
            if !out.iter().any(|f| f.role == r) {
                out[i].role = r.into();
            }
        }
    }
    let order = ["inbox", "sent", "drafts", "archive", "spam", "trash", "custom"];
    out.sort_by_key(|f| (order.iter().position(|r| *r == f.role), f.name.to_lowercase()));
    out
}

pub async fn folders(s: &mut Session) -> Res<Vec<Folder>> {
    let list = assign_roles(super::wire::list(s).await?);
    // INBOX есть всегда; без неё ответу верить нельзя — иначе сотрём кэш.
    if !list.iter().any(|f| f.role == "inbox") {
        return Err(MailError::new("server", "The server did not list the inbox"));
    }
    Ok(list)
}

/// Компактная запись набора UID: 1,2,3,7 → "1:3,7".
pub fn uid_set(uids: &[u32]) -> String {
    let mut v = uids.to_vec();
    v.sort_unstable();
    v.dedup();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < v.len() {
        let mut j = i;
        while j + 1 < v.len() && v[j + 1] == v[j] + 1 {
            j += 1;
        }
        out.push(if i == j { v[i].to_string() } else { format!("{}:{}", v[i], v[j]) });
        i = j + 1;
    }
    out.join(",")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(path: &str, attrs: &[&'static str]) -> RawFolder {
        RawFolder { path: path.into(), delimiter: Some("/".into()), attrs: attrs.to_vec() }
    }
    fn roles(v: Vec<RawFolder>) -> Vec<(String, String)> {
        assign_roles(v).into_iter().map(|f| (f.name, f.role)).collect()
    }
    fn pair(a: &str, b: &str) -> (String, String) {
        (a.into(), b.into())
    }

    #[test]
    fn uid_sets() {
        assert_eq!(uid_set(&[7, 1, 3, 2, 9, 10]), "1:3,7,9:10");
        assert_eq!(uid_set(&[]), "");
    }

    #[test]
    fn gmail_folders() {
        let r = roles(vec![f("INBOX", &[]), f("[Gmail]", &["noselect"]), f("[Gmail]/All Mail", &["all"]), f("[Gmail]/Starred", &["flagged"]), f("[Gmail]/Sent Mail", &["sent"])]);
        assert_eq!(r, [pair("INBOX", "inbox"), pair("[Gmail]/Sent Mail", "sent"), pair("[Gmail]/All Mail", "archive")]);
    }

    #[test]
    fn names_are_used_only_without_server_marks() {
        let r = roles(vec![f("Trash", &[]), f("Bin", &["trash"]), f("INBOX/Sent", &[]), f("inbox", &[])]);
        assert_eq!(r, [pair("inbox", "inbox"), pair("Sent", "sent"), pair("Bin", "trash"), pair("Trash", "custom")]);
        assert_eq!(role_by_name("Отправленные"), Some("sent"));
    }

    #[test]
    fn plain_text_login_only_to_this_computer() {
        let s = |host: &str, security| Server { host: host.into(), port: 143, security };
        assert_eq!(check_server(&s("mail.acme.io", Security::None)).unwrap_err().kind, "input");
        assert!(check_server(&s("127.0.0.1", Security::None)).is_ok());
        assert!(check_server(&s("mail.acme.io", Security::Starttls)).is_ok());
        assert!(check_server(&s(" ", Security::Tls)).is_err());
    }
}
