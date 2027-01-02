//! Учётки, синхронизация и действия с письмами. Не зависит от Tauri — проверяется тестами.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::net::{self, timed, uid_set, Session, OP_TIMEOUT};
use super::store::Store;
use super::types::*;
use super::{parse, smtp, wire};

/// Столько байт письма хватает для заголовков и первых строк; короткие письма приходят целиком.
const HEAD_BYTES: usize = 32 * 1024;
const CHUNK: usize = 50;
/// Крупные письма не кэшируем: открываются с сервера каждый раз.
const MAX_CACHED: usize = 8 * 1024 * 1024;
const IDLE_CHECK: Duration = Duration::from_secs(5);

#[path = "sync.rs"]
mod sync;

struct Conn {
    condstore: bool,
    qresync: bool,
    session: Session,
    selected: Option<String>,
    used: Instant,
}
type Slot = Arc<tokio::sync::Mutex<Option<Conn>>>;

pub struct Engine {
    pub(super) google: super::google::Google,
    accounts_file: PathBuf,
    accounts: Mutex<Vec<Account>>,
    store: Mutex<Store>,
    conns: Mutex<HashMap<String, Slot>>,
    passwords: Mutex<HashMap<String, String>>,
    watchers: Mutex<HashMap<String, tokio::task::JoinHandle<()>>>,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or_default()
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Engine {
    pub fn open(config_dir: &Path, data_dir: &Path) -> Res<Self> {
        std::fs::create_dir_all(config_dir)?;
        std::fs::create_dir_all(data_dir)?;
        let accounts_file = config_dir.join("mail-accounts.json");
        let accounts = match std::fs::read_to_string(&accounts_file) {
            Ok(s) => serde_json::from_str(&s).map_err(|e| MailError::new("input", format!("{}: {e}", accounts_file.display())))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(MailError::new("input", format!("{}: {e}", accounts_file.display()))),
        };
        Ok(Self {
            google: Default::default(),
            accounts_file,
            accounts: Mutex::new(accounts),
            store: Mutex::new(Store::open(&data_dir.join("mail.sqlite"))?),
            conns: Mutex::default(),
            passwords: Mutex::default(),
            watchers: Mutex::default(),
        })
    }

    // ---------------------------------------------------------------- учётки
    pub fn account(&self, id: &str) -> Res<Account> {
        lock(&self.accounts).iter().find(|a| a.id == id).cloned().ok_or_else(|| MailError::new("input", "No such mail account"))
    }

    pub fn views(&self) -> Res<Vec<AccountView>> {
        let accounts = lock(&self.accounts).clone();
        let st = lock(&self.store);
        accounts
            .into_iter()
            .map(|account| Ok(AccountView { folders: st.folders(&account.id)?, synced_at: st.synced_at(&account.id)?, account }))
            .collect()
    }

    fn save(&self, list: &[Account]) -> Res<()> {
        let text = serde_json::to_string_pretty(list).map_err(|e| MailError::new("input", e.to_string()))?;
        // Через временный файл: обрыв записи не должен стереть список учёток.
        let tmp = self.accounts_file.with_extension("json.tmp");
        std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &self.accounts_file)).map_err(|e| MailError::new("input", format!("{}: {e}", self.accounts_file.display())))
    }

    pub fn import_accounts(&self, incoming: Vec<Account>, commit: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let mut current = lock(&self.accounts);
        let mut next = current.clone();
        let mut ids = HashSet::new();
        for a in incoming {
            if a.id.len() != 12 || !a.id.bytes().all(|c| c.is_ascii_hexdigit()) || !ids.insert(a.id.clone()) {
                return Err("Invalid mail account".into());
            }
            if let Some(old) = next.iter_mut().find(|x| x.id == a.id) {
                if !old.email.eq_ignore_ascii_case(&a.email) || old.imap.host != a.imap.host {
                    return Err("Mail account conflict".into());
                }
                // Keep the local profile when its keychain entry would follow a different connection.
                if old.imap == a.imap && old.smtp == a.smtp && old.auth == a.auth
                    && old.login_name() == a.login_name() {
                    *old = a;
                }
            } else if next.iter().any(|x| x.email.eq_ignore_ascii_case(&a.email) && x.imap.host == a.imap.host) {
                return Err("Duplicate mail account".into());
            } else {
                next.push(a);
            }
        }
        if *current == next { return commit(); }
        self.save(&next).map_err(|e| e.message)?;
        if let Err(err) = commit() {
            self.save(&current).map_err(|e| e.message)?;
            return Err(err);
        }
        *current = next;
        Ok(())
    }

    pub fn add(&self, mut a: Account) -> Res<Account> {
        let mut list = lock(&self.accounts);
        if list.iter().any(|x| x.email.eq_ignore_ascii_case(&a.email) && x.imap.host == a.imap.host) {
            return Err(MailError::new("input", format!("{} is already added", a.email)));
        }
        let mut b = [0u8; 6];
        getrandom::getrandom(&mut b).map_err(|e| MailError::new("input", e.to_string()))?;
        a.id = b.iter().map(|x| format!("{x:02x}")).collect();
        let mut next = list.clone();
        next.push(a.clone());
        self.save(&next)?;
        *list = next;
        Ok(a)
    }

    pub fn update(&self, a: Account) -> Res<()> {
        let mut list = lock(&self.accounts);
        let mut next = list.clone();
        let slot = next.iter_mut().find(|x| x.id == a.id).ok_or_else(|| MailError::new("input", "No such mail account"))?;
        *slot = a;
        self.save(&next)?;
        *list = next;
        Ok(())
    }

    pub fn set_default_days(&self, days: u32) -> Res<()> {
        if !matches!(days, 30 | 90 | 365) {
            return Err(MailError::new("input", "Invalid sync period"));
        }
        let mut list = lock(&self.accounts);
        let mut next = list.clone();
        for a in &mut next {
            if a.inherit_days.unwrap_or(a.days == 90) {
                a.days = days;
                a.inherit_days = Some(true);
            }
        }
        if *list != next {
            self.save(&next)?;
            *list = next;
        }
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Res<()> {
        let mut list = lock(&self.accounts);
        let next: Vec<_> = list.iter().filter(|a| a.id != id).cloned().collect();
        self.save(&next)?;
        *list = next;
        lock(&self.conns).remove(id);
        self.set_watcher(id, None);
        self.google.forget(id);
        lock(&self.passwords).remove(id);
        lock(&self.store).remove_account(id)
    }

    pub fn set_password(&self, id: &str, password: &str) {
        lock(&self.passwords).insert(id.into(), password.into());
        lock(&self.conns).remove(id);
    }

    pub fn password(&self, id: &str) -> Option<String> {
        lock(&self.passwords).get(id).cloned()
    }

    pub fn set_cache_limit(&self, mb: u32) -> Res<()> {
        let mut st = lock(&self.store);
        st.cache_limit = i64::from(mb.clamp(64, 8192)) * 1024 * 1024;
        st.trim_cache()
    }

    pub fn changes(&self, after: Option<i64>, revisit: &[(String, String, u32)]) -> Res<Changes> {
        let st = lock(&self.store);
        st.revisit(revisit)?;
        st.changes(after)
    }

    #[cfg(test)]
    pub fn messages(&self) -> Res<Vec<Message>> {
        lock(&self.store).messages()
    }

    // ---------------------------------------------------------------- соединение
    fn slot(&self, id: &str) -> Slot {
        lock(&self.conns).entry(id.into()).or_default().clone()
    }

    async fn secret(&self, a: &Account) -> Res<String> {
        match a.auth {
            Auth::Google => self.google.token(a).await,
            Auth::Password => self.password(&a.id).ok_or_else(|| MailError::new("auth", "No password for this account")),
        }
    }

    pub fn reset_login(&self, id: &str) {
        lock(&self.passwords).remove(id);
        lock(&self.conns).remove(id);
    }

    async fn dial(&self, a: &Account) -> Res<Conn> {
        let secret = self.secret(a).await?;
        let mut session = net::login(net::connect(&a.imap).await?, a, &secret).await?;
        let caps = timed(OP_TIMEOUT, session.capabilities()).await?;
        let qresync = caps.has_str("QRESYNC") && wire::enable_qresync(&mut session).await?;
        let condstore = qresync || caps.has_str("CONDSTORE");
        Ok(Conn { condstore, qresync, session, selected: None, used: Instant::now() })
    }

    async fn ready<'a>(&self, a: &Account, slot: &'a mut Option<Conn>) -> Res<&'a mut Conn> {
        if let Some(c) = slot.as_mut() {
            if c.used.elapsed() > IDLE_CHECK && timed(Duration::from_secs(8), wire::command(&mut c.session, "NOOP")).await.is_err() {
                *slot = None;
            }
        }
        if slot.is_none() {
            *slot = Some(self.dial(a).await?);
        }
        let c = slot.as_mut().expect("connected above");
        c.used = Instant::now();
        Ok(c)
    }

    /// Возвращает число писем в папке.
    async fn select(&self, account: &str, c: &mut Conn, folder: &str) -> Res<u32> {
        c.selected = None;
        let mb = wire::select(&mut c.session, folder, false).await?;
        c.selected = Some(folder.into());
        if let Some(v) = mb.uid_validity {
            lock(&self.store).check_validity(account, folder, v)?;
        }
        Ok(mb.exists)
    }

    /// Папка уже выбрана — повторный SELECT не нужен (для пометок и чтения).
    async fn ensure_selected(&self, account: &str, c: &mut Conn, folder: &str) -> Res<()> {
        if c.selected.as_deref() != Some(folder) {
            self.select(account, c, folder).await?;
        }
        Ok(())
    }

    pub fn set_watcher(&self, id: &str, task: Option<tokio::task::JoinHandle<()>>) {
        let mut watchers = lock(&self.watchers);
        if let Some(old) = watchers.remove(id) {
            old.abort();
        }
        if let Some(handle) = task {
            watchers.insert(id.to_string(), handle);
        }
    }

    /// Отдельное соединение: ожидание IDLE не занимает очередь чтения и отправки.
    pub async fn watch_inbox(&self, id: &str, ready: impl FnOnce(), changed: impl Fn()) -> Res<()> {
        use async_imap::extensions::idle::IdleResponse;
        use imap_proto::{MailboxDatum, Response};
        let a = self.account(id)?;
        let secret = self.secret(&a).await?;
        let mut session = net::login(net::connect(&a.imap).await?, &a, &secret).await?;
        if !timed(OP_TIMEOUT, session.capabilities()).await?.has_str("IDLE") {
            return Ok(());
        }
        timed(OP_TIMEOUT, session.select("INBOX")).await?;
        let mut on_ready = Some(ready);
        loop {
            let mut idle = session.idle();
            timed(OP_TIMEOUT, idle.init()).await?;
            if let Some(callback) = on_ready.take() {
                callback();
            }
            let (wait, stop) = idle.wait();
            // Даже с серверными keepalive перевыставляем IDLE до 29 минут.
            let event = tokio::time::timeout(Duration::from_secs(25 * 60), wait).await.unwrap_or(Ok(IdleResponse::Timeout))?;
            drop(stop);
            let notify = match event {
                IdleResponse::ManualInterrupt => return Err(MailError::new("network", "IDLE disconnected")),
                IdleResponse::NewData(r) => matches!(
                    r.parsed(),
                    Response::MailboxData(MailboxDatum::Exists(_)) | Response::Fetch(..) | Response::Expunge(_) | Response::Vanished { .. }
                ),
                IdleResponse::Timeout => false,
            };
            session = timed(OP_TIMEOUT, idle.done()).await?;
            if notify {
                changed();
            }
        }
    }

    // ---------------------------------------------------------------- проверка перед добавлением
    pub async fn probe(&self, a: &Account, secret: &str, step: impl Fn(&str, &str)) -> Result<(), (&'static str, MailError)> {
        let c = net::connect(&a.imap).await.map_err(|e| ("connect", e))?;
        step("connect", &format!("{}:{}", a.imap.host, a.imap.port));
        let mut s = net::login(c, a, secret).await.map_err(|e| ("login", e))?;
        step("login", a.login_name());
        let list = net::folders(&mut s).await.map_err(|e| ("folders", e))?;
        step("folders", &list.len().to_string());
        let _ = timed(Duration::from_secs(5), s.logout()).await;
        smtp::probe(a, secret).await.map_err(|e| ("smtp", e))?;
        step("smtp", &format!("{}:{}", a.smtp.host, a.smtp.port));
        Ok(())
    }

    // ---------------------------------------------------------------- синхронизация
    fn keep(&self, a: &Account, folder: &str, got: &[wire::Item]) -> Res<()> {
        let st = lock(&self.store);
        st.atomic(|st| {
            for f in got.iter().filter(|f| !f.deleted) {
                let Some(raw) = &f.body else { continue };
                let whole = raw.len() <= MAX_CACHED && f.size.is_some_and(|s| s as usize <= raw.len());
                let mut m = parse::meta(raw);
                // Дата из будущего или 1970 года ломает порядок ленты — берём время получения.
                m.date = m.date.filter(|d| (946_684_800..=now() + 86_400).contains(d));
                st.insert(&a.id, folder, f.uid, &m, f.received.unwrap_or_else(now), f.unread, f.starred, whole.then_some(raw), f.size)?;
            }
            st.trim_cache()
        })
    }

    /// Письма по одному и целиком; нечитаемое сохраняется пустой строкой, чтобы не спотыкаться о него снова.
    async fn one_by_one(&self, a: &Account, c: &mut Conn, folder: &str, uids: &[u32]) -> Res<()> {
        let mut broken = true; // после ошибки разбора поток рассинхронизирован
        for uid in uids {
            if broken {
                *c = self.dial(a).await?;
                self.select(&a.id, c, folder).await?;
                broken = false;
            }
            match wire::fetch(&mut c.session, &uid.to_string(), "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[])").await {
                Ok(got) => self.keep(a, folder, &got)?,
                Err(e) if e.kind == "parse" => {
                    broken = true;
                    lock(&self.store).insert(&a.id, folder, *uid, &parse::Meta::default(), now(), false, false, None, None)?;
                }
                Err(e) => return Err(e),
            }
        }
        if broken {
            *c = self.dial(a).await?;
            self.select(&a.id, c, folder).await?;
        }
        Ok(())
    }

    // ---------------------------------------------------------------- чтение
    pub(super) fn mail_store(&self) -> std::sync::MutexGuard<'_, Store> {
        lock(&self.store)
    }

    pub fn cached_raw(&self, id: &str, folder: &str, uid: u32) -> Res<Option<Vec<u8>>> {
        lock(&self.store).raw(id, folder, uid)
    }

    pub async fn raw(&self, id: &str, folder: &str, uid: u32) -> Res<Vec<u8>> {
        if let Some(r) = self.cached_raw(id, folder, uid)? {
            return Ok(r);
        }
        let a = self.account(id)?;
        let slot = self.slot(id);
        let mut guard = slot.lock().await;
        let r = async {
            let c = self.ready(&a, &mut guard).await?;
            self.ensure_selected(id, c, folder).await?;
            let got = wire::fetch(&mut c.session, &uid.to_string(), "(UID BODY.PEEK[])").await?;
            got.into_iter().find_map(|f| f.body).ok_or_else(|| MailError::new("server", "This message is no longer on the server"))
        }
        .await;
        match r {
            Ok(raw) => {
                if raw.len() <= MAX_CACHED {
                    let body = parse::body(&raw, false);
                    lock(&self.store).atomic(|st| {
                        st.set_raw(id, folder, uid, &raw, &body)?;
                        st.trim_cache()
                    })?;
                }
                Ok(raw)
            }
            Err(e) => {
                if e.breaks_connection() {
                    *guard = None;
                }
                Err(e)
            }
        }
    }

    // ---------------------------------------------------------------- пометки и перемещение
    pub async fn set_flags(&self, id: &str, folder: &str, uids: &[u32], seen: Option<bool>, flagged: Option<bool>) -> Res<()> {
        if uids.is_empty() {
            return Ok(());
        }
        let a = self.account(id)?;
        let slot = self.slot(id);
        let mut guard = slot.lock().await;
        let r = async {
            let c = self.ready(&a, &mut guard).await?;
            self.ensure_selected(id, c, folder).await?;
            for (flag, on) in [("\\Seen", seen), ("\\Flagged", flagged)] {
                if let Some(on) = on {
                    let sign = if on { '+' } else { '-' };
                    wire::command(&mut c.session, &format!("UID STORE {} {sign}FLAGS.SILENT ({flag})", uid_set(uids))).await?;
                }
            }
            Ok(())
        }
        .await;
        match r {
            Ok(()) => {
                let st = lock(&self.store);
                for u in uids {
                    st.set_flags(id, folder, *u, seen.map(|s| !s), flagged)?;
                }
                Ok(())
            }
            Err(e) => {
                let e: MailError = e;
                if e.breaks_connection() {
                    *guard = None;
                }
                Err(e)
            }
        }
    }

    async fn select_for_removal(&self, id: &str, c: &mut Conn, folder: &str, uids: &[u32]) -> Res<Vec<Message>> {
        // SELECT сбрасывает кэш при смене UIDVALIDITY. В этом случае старые
        // номера могут указывать на чужие письма, MOVE и EXPUNGE недопустимы.
        self.select(id, c, folder).await?;
        let messages = lock(&self.store).by_uids(id, folder, uids)?;
        if messages.len() != uids.len() {
            return Err(MailError::new("folderChanged", "Message UIDs no longer match the selected folder"));
        }
        Ok(messages)
    }

    /// `target` — путь папки или роль (archive, trash, spam, inbox).
    /// Возвращает путь папки назначения.
    pub async fn move_to(&self, id: &str, folder: &str, uids: &[u32], target: &str) -> Res<String> {
        let a = self.account(id)?;
        let slot = self.slot(id);
        let mut guard = slot.lock().await;
        let r = self.move_inner(&a, &mut guard, folder, uids, target).await;
        if r.as_ref().is_err_and(MailError::breaks_connection) {
            *guard = None;
        }
        r
    }

    async fn move_inner(&self, a: &Account, slot: &mut Option<Conn>, folder: &str, uids: &[u32], target: &str) -> Res<String> {
        let list = lock(&self.store).folders(&a.id)?;
        let c = self.ready(a, slot).await?;
        let found = list.iter().find(|f| f.path == target || (f.role == target && target != "custom")).map(|f| f.path.clone());
        let dest = match (found, target) {
            (Some(p), _) => p,
            (None, "archive" | "trash" | "spam") => {
                let name = match target { "archive" => "Archive", "trash" => "Trash", _ => "Junk" };
                timed(OP_TIMEOUT, c.session.create(name)).await?;
                let list = net::folders(&mut c.session).await?;
                lock(&self.store).set_folders(&a.id, &list)?;
                name.to_string()
            }
            _ => return Err(MailError::new("input", "No such folder")),
        };
        if dest == folder || uids.is_empty() {
            return Ok(dest);
        }
        let messages = self.select_for_removal(&a.id, c, folder, uids).await?;
        let set = uid_set(uids);
        if timed(OP_TIMEOUT, c.session.capabilities()).await?.has_str("MOVE") {
            timed(OP_TIMEOUT, c.session.uid_mv(&set, &dest)).await?;
        } else {
            timed(OP_TIMEOUT, c.session.uid_copy(&set, &dest)).await?;
            expunge(c, &set).await?;
        }
        // У письма в новой папке другой номер — находим его, чтобы не терять из ленты.
        let exists = self.select(&a.id, c, &dest).await?;
        // Новые копии — последние в папке: узнаём номера одним запросом, а не поиском каждого письма.
        let mut moved: HashMap<String, u32> = HashMap::new();
        if messages.len() > 1 && exists > 0 {
            let first = exists.saturating_sub(messages.len() as u32 - 1).max(1);
            for i in wire::message_ids(&mut c.session, first).await? {
                let id = i.body.map(|b| parse::meta(&b).message_id).unwrap_or_default();
                let uid = moved.entry(id).or_default();
                *uid = i.uid.max(*uid);
            }
        }
        for Message { uid, message_id: mid, .. } in messages {
            let new = if mid.is_empty() || mid.contains(['"', '\\', '\r', '\n']) {
                None
            } else if let Some(uid) = moved.get(&mid) {
                Some(*uid)
            } else {
                wire::search(&mut c.session, &format!("HEADER Message-ID \"{mid}\"")).await?.into_iter().max()
            };
            let st = lock(&self.store);
            match new {
                Some(n) => st.relocate(&a.id, folder, uid, &dest, n)?,
                None => st.remove(&a.id, folder, &[uid])?,
            }
        }
        lock(&self.store).remove(&a.id, folder, uids)?;
        Ok(dest)
    }

    /// Удаляет насовсем (из корзины и для заменённых черновиков).
    pub async fn delete(&self, id: &str, folder: &str, uids: &[u32]) -> Res<()> {
        if uids.is_empty() {
            return Ok(());
        }
        let a = self.account(id)?;
        let slot = self.slot(id);
        let mut guard = slot.lock().await;
        let r = async {
            let c = self.ready(&a, &mut guard).await?;
            self.select_for_removal(id, c, folder, uids).await?;
            expunge(c, &uid_set(uids)).await
        }
        .await;
        if r.as_ref().is_err_and(MailError::breaks_connection) {
            *guard = None;
        }
        r?;
        lock(&self.store).remove(id, folder, uids)
    }

    // ---------------------------------------------------------------- отправка
    async fn append(&self, a: &Account, role: &str, flags: &str, raw: &[u8]) -> Res<()> {
        let list = lock(&self.store).folders(&a.id)?;
        let Some(dest) = list.iter().find(|f| f.role == role).map(|f| f.path.clone()) else {
            return Err(MailError::new("server", format!("The server has no {role} folder")));
        };
        let slot = self.slot(&a.id);
        let mut guard = slot.lock().await;
        let r = async {
            let c = self.ready(a, &mut guard).await?;
            timed(OP_TIMEOUT, c.session.append(&dest, Some(flags), None, raw)).await?;
            self.sync_folder(a, c, &dest, &SyncOptions::default(), &|_, _| {}).await.map(|_| ())
        }
        .await;
        if r.as_ref().is_err_and(MailError::breaks_connection) {
            *guard = None;
        }
        r
    }

    /// Ok(Some(..)) — письмо ушло, но копия в «Отправленных» не сохранилась.
    pub async fn send(&self, o: &Outgoing) -> Res<Option<MailError>> {
        let a = self.account(&o.account)?;
        let secret = self.secret(&a).await?;
        let m = smtp::build(&a, o, false)?;
        let raw = m.formatted();
        smtp::send(&a, &secret, m).await?;
        // Gmail сам кладёт копию в «Отправленные».
        let copy = if a.provider == "gmail" {
            let sent = lock(&self.store).folders(&a.id)?.into_iter().find(|f| f.role == "sent");
            match sent {
                Some(f) => self.sync_with(&a.id, Some(&f.path), &SyncOptions::default(), |_, _| {}).await.map(|_| ()),
                None => Ok(()),
            }
        } else {
            self.append(&a, "sent", "(\\Seen)", &raw).await
        };
        Ok(copy.err())
    }

    pub async fn save_draft(&self, o: &Outgoing) -> Res<()> {
        let a = self.account(&o.account)?;
        let raw = smtp::build(&a, o, true)?.formatted();
        self.append(&a, "drafts", "(\\Draft \\Seen)", &raw).await
    }
}

async fn expunge(c: &mut Conn, set: &str) -> Res<()> {
    // Без UIDPLUS сервер умеет удалять только всё помеченное разом, включая чужие
    // пометки. Тогда лишь помечаем: сервер уберёт письмо сам.
    let uidplus = timed(OP_TIMEOUT, c.session.capabilities()).await?.has_str("UIDPLUS");
    wire::command(&mut c.session, &format!("UID STORE {set} +FLAGS.SILENT (\\Deleted)")).await?;
    if uidplus {
        wire::command(&mut c.session, &format!("UID EXPUNGE {set}")).await?;
    }
    Ok(())
}

/// 22-Dec-2026 (UTC) — формат дат IMAP SEARCH.
fn imap_date(ts: i64) -> String {
    let z = ts.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{d}-{}-{y}", wire::MONTHS[(m - 1) as usize])
}

#[cfg(test)]
#[path = "engine_tests.rs"]
mod tests;
