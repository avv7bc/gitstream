use serde::{Deserialize, Serialize};

/// Шифрование соединения. `None` разрешено только для localhost (см. net.rs).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    Tls,
    Starttls,
    None,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub security: Security,
}

fn default_days() -> u32 {
    90
}
fn default_true() -> bool {
    true
}
fn default_color() -> u8 {
    1
}

#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    #[default]
    Password,
    Google,
}

/// Почтовая учётка. Пароль здесь не хранится — он в системном хранилище ключей.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Account {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub email: String,
    /// Логин на сервере; пусто = адрес почты.
    #[serde(default)]
    pub login: String,
    /// Имя отправителя в письмах.
    #[serde(default)]
    pub sender: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub auth: Auth,
    /// Номер lane-цвета скина (1..=6).
    #[serde(default = "default_color")]
    pub color: u8,
    pub imap: Server,
    pub smtp: Server,
    /// За сколько дней хранить письма на компьютере.
    #[serde(default = "default_days")]
    pub days: u32,
    /// У старых учёток наследуется только прежнее стандартное значение (90 дней).
    #[serde(default)]
    pub inherit_days: Option<bool>,
    #[serde(default = "default_true")]
    pub notify: bool,
    #[serde(default)]
    pub signature: String,
}

impl Account {
    pub fn login_name(&self) -> &str {
        if self.login.is_empty() {
            &self.email
        } else {
            &self.login
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Folder {
    /// Имя на сервере (modified UTF-7) — только для команд IMAP.
    pub path: String,
    /// Читаемое имя.
    pub name: String,
    /// inbox | sent | drafts | archive | spam | trash | custom
    pub role: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct AccountView {
    #[serde(flatten)]
    pub account: Account,
    pub folders: Vec<Folder>,
    /// Время последней успешной синхронизации, unix-секунды.
    pub synced_at: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Person {
    pub name: String,
    pub email: String,
}

/// Связь письма с git-хостингом: репозиторий и, если известно, PR/issue/коммит/тег.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct GitRef {
    /// "owner/repo"
    pub slug: String,
    /// Хост репозитория (github.com, gitlab.example.org); пусто, если неизвестен.
    #[serde(default)]
    pub host: String,
    pub pr: Option<u32>,
    pub issue: Option<u32>,
    pub sha: Option<String>,
    pub tag: Option<String>,
    /// Ссылка на страницу (PR, issue…).
    pub url: Option<String>,
}

/// Письмо в списке (без тела).
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub account: String,
    pub folder: String,
    pub role: String,
    pub uid: u32,
    pub message_id: String,
    /// References + In-Reply-To, от старых к новым.
    pub references: Vec<String>,
    pub subject: String,
    pub from: Person,
    pub to: Vec<Person>,
    pub cc: Vec<Person>,
    pub date: i64,
    pub unread: bool,
    pub starred: bool,
    pub snippet: String,
    pub attachments: bool,
    /// Рассылка или уведомление, а не письмо от человека.
    pub automated: bool,
    pub git: Option<GitRef>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Attachment {
    pub index: usize,
    pub name: String,
    pub size: usize,
    /// Патч git (format-patch / diff) — можно применить к репозиторию.
    pub patch: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Body {
    pub bcc: Vec<Person>,
    /// Очищенный HTML; None — письмо только текстовое.
    pub html: Option<String>,
    pub text: String,
    /// У HTML свои цвета: показываем на светлом листе, иначе текст сольётся с темой.
    pub styled: bool,
    pub blocked_images: usize,
    pub attachments: Vec<Attachment>,
    /// Само письмо — патч (git send-email).
    pub inline_patch: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AttachedFile {
    pub name: String,
    pub data: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Outgoing {
    #[serde(default)]
    pub attached: Vec<AttachedFile>,
    pub account: String,
    pub to: Vec<Person>,
    #[serde(default)]
    pub cc: Vec<Person>,
    #[serde(default)]
    pub bcc: Vec<Person>,
    pub subject: String,
    pub text: String,
    pub html: String,
    #[serde(default)]
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub references: Vec<String>,
    /// Пути файлов на диске.
    #[serde(default)]
    pub files: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct MailError {
    /// auth | network | tls | timeout | parse | server | keyring | input
    pub kind: &'static str,
    pub message: String,
}

impl MailError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
    /// После такой ошибки соединением пользоваться нельзя.
    pub fn breaks_connection(&self) -> bool {
        matches!(self.kind, "network" | "tls" | "timeout" | "auth" | "parse")
    }
}

impl std::fmt::Display for MailError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<rusqlite::Error> for MailError {
    fn from(e: rusqlite::Error) -> Self {
        Self::new("server", format!("Mail cache: {e}"))
    }
}
impl From<std::io::Error> for MailError {
    fn from(e: std::io::Error) -> Self {
        Self::new("network", e.to_string())
    }
}
impl From<async_imap::error::Error> for MailError {
    fn from(e: async_imap::error::Error) -> Self {
        use async_imap::error::Error as E;
        // Отказ сервера приходит как `code: …, info: Some("текст")` — человеку нужен только текст.
        let full = e.to_string();
        let text = match full.split_once("info: Some(\"") {
            Some((_, t)) => t.trim_end_matches("\")").replace("\\\"", "\""),
            None => full,
        };
        // Библиотека заворачивает ответ, который не смогла разобрать, в io::Error
        // и прикладывает его целиком — в сообщение письмо попасть не должно.
        if text.contains("during parsing of") || matches!(e, E::Parse(_)) {
            return Self::new("parse", "The server sent a reply that could not be read");
        }
        let kind = match &e {
            E::Io(_) | E::ConnectionLost => "network",
            E::Validate(_) => "input",
            _ => "server",
        };
        Self::new(kind, text.chars().take(300).collect::<String>())
    }
}

pub type Res<T> = Result<T, MailError>;

/// Параметры запроса. Интервалы папок задаются в минутах, 0 — только при открытии.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncOptions {
    pub full: bool,
    pub scheduled: bool,
    pub startup: bool,
    pub minutes: u32,
    pub active: Vec<String>,
    pub intervals: std::collections::HashMap<String, u32>,
    pub full_hours: u32,
    pub offline: bool,
    pub attachments: bool,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub revision: i64,
    pub updates: Vec<Message>,
    pub removed: Vec<(String, String, u32)>,
    pub folders_changed: bool,
    pub synced: std::collections::HashMap<String, i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DraftKey {
    pub account: String,
    pub folder: String,
    pub uid: u32,
    pub message_id: String,
}

#[derive(Serialize, Debug)]
pub struct PendingSend {
    pub id: i64,
    pub account: String,
    pub subject: String,
    pub due: i64,
    pub status: String,
    pub draft: Option<DraftKey>,
}

pub type SearchHit = (String, String, u32, Vec<String>);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_refusal_shows_only_its_text() {
        let e = MailError::from(async_imap::error::Error::No("code: None, info: Some(\"[AUTHENTICATIONFAILED] Bad login\")".into()));
        assert_eq!((e.kind, e.message.as_str()), ("server", "[AUTHENTICATIONFAILED] Bad login"));
    }
}
