//! Быстрые проверки + сценарии на живом сервере. Последние включаются вручную:
//!   scripts/mail-test-server.sh   # поднимает Dovecot и GreenMail в docker, печатает переменные
//!   GS_TEST_IMAP=… GS_TEST_MAIL=… cargo test mail::engine -- --ignored
use super::*;
use crate::mail::smtp::tests::{account, letter};

fn temp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("gs-mail-{name}-{}-{}", std::process::id(), now()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

#[test]
fn imap_dates() {
    assert_eq!(imap_date(0), "1-Jan-1970");
    assert_eq!(imap_date(1_797_937_920), "22-Dec-2026");
    assert_eq!(imap_date(1_709_164_800), "29-Feb-2024");
}

#[test]
fn accounts_survive_restart_without_password() {
    let d = temp("acc");
    let e = Engine::open(&d, &d).unwrap();
    let a = e.add(account()).unwrap();
    e.set_password(&a.id, "s3cret-pass");
    assert_eq!(e.add(account()).unwrap_err().kind, "input", "duplicate");
    let text = std::fs::read_to_string(d.join("mail-accounts.json")).unwrap();
    assert!(!text.contains("s3cret-pass"));
    let e = Engine::open(&d, &d).unwrap();
    assert_eq!(e.views().unwrap()[0].account, a);
    e.remove(&a.id).unwrap();
    assert!(Engine::open(&d, &d).unwrap().views().unwrap().is_empty());
    std::fs::remove_dir_all(&d).unwrap();
}

#[test]
fn sync_period_preserves_existing_and_explicit_overrides() {
    let dir = temp("period");
    let e = Engine::open(&dir, &dir).unwrap();
    let default = e.add(account()).unwrap();
    let legacy = e.add(Account { days: 30, email: "legacy@example.org".into(), ..account() }).unwrap();
    let pinned = e.add(Account { inherit_days: Some(false), email: "fixed@example.org".into(), ..account() }).unwrap();
    e.set_default_days(30).unwrap();
    e.set_default_days(365).unwrap();
    assert!(e.set_default_days(0).is_err());
    let saved = Engine::open(&dir, &dir).unwrap();
    assert_eq!(saved.account(&default.id).unwrap().days, 365);
    assert_eq!(saved.account(&legacy.id).unwrap().days, 30);
    assert_eq!(saved.account(&pinned.id).unwrap().days, 90);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn broken_account_file_is_not_overwritten() {
    let d = temp("broken");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("mail-accounts.json"), "{oops").unwrap();
    assert!(Engine::open(&d, &d).is_err());
    assert_eq!(std::fs::read_to_string(d.join("mail-accounts.json")).unwrap(), "{oops");
    std::fs::remove_dir_all(&d).unwrap();
}

fn port(var: &str) -> u16 {
    std::env::var(var).unwrap_or_else(|_| panic!("{var} is not set")).parse().unwrap()
}

async fn live(name: &str, imap: u16, user: &str, password: &str) -> (Engine, Account, PathBuf) {
    let d = temp(name);
    let e = Engine::open(&d, &d).unwrap();
    let mut a = account();
    a.email = user.into();
    a.imap.port = imap;
    let a = e.add(a).unwrap();
    e.set_password(&a.id, password);
    (e, a, d)
}

fn raw_letter(n: u32, extra: &str) -> Vec<u8> {
    format!("Message-ID: <n{n}@acme.io>\r\nFrom: Bob <bob@acme.io>\r\nTo: alex@acme.io\r\nSubject: Letter {n}\r\n{extra}Content-Type: text/plain; charset=utf-8\r\n\r\nТекст {n}\r\n").into_bytes()
}

#[tokio::test]
#[ignore = "needs a mail server"]
async fn dovecot_full_cycle() {
    let user = format!("user{}@acme.io", now());
    let (e, a, d) = live("dove", port("GS_TEST_IMAP"), &user, "pass").await;
    let id = a.id.as_str();
    e.sync(id, None, |_, _| {}).await.unwrap();
    let folders = e.views().unwrap()[0].folders.clone();
    assert_eq!(folders[0].role, "inbox");

    // 120 писем: загрузка частями
    {
        let slot = e.slot(id);
        let mut g = slot.lock().await;
        let c = e.ready(&a, &mut g).await.unwrap();
        for n in 0..120 {
            c.session.append("INBOX", None, None, raw_letter(n, "")).await.unwrap();
        }
        c.session.create(crate::mail::utf7::encode("Проекты & дела")).await.unwrap();
    }
    let steps = std::sync::Mutex::new(vec![]);
    let fresh = e.sync(id, None, |a, b| steps.lock().unwrap().push((a, b))).await.unwrap();
    assert_eq!((fresh.len(), steps.into_inner().unwrap()), (120, vec![(50, 120), (100, 120), (120, 120)]));
    assert!(e.sync(id, None, |_, _| {}).await.unwrap().is_empty(), "second sync finds nothing new");
    let custom = e.views().unwrap()[0].folders.iter().find(|f| f.name == "Проекты & дела").cloned().expect("decoded folder name");

    // пометки доходят до сервера: читаем их вторым клиентом
    let uid = |n: u32| e.messages().unwrap().iter().find(|m| m.message_id == format!("n{n}@acme.io")).map(|m| (m.folder.clone(), m.uid, m.unread, m.starred));
    let (_, u5, unread, _) = uid(5).unwrap();
    assert!(unread);
    e.set_flags(id, "INBOX", &[u5], Some(true), Some(true)).await.unwrap();
    let (e2, a2, d2) = live("dove2", port("GS_TEST_IMAP"), &user, "pass").await;
    e2.sync(&a2.id, None, |_, _| {}).await.unwrap();
    let seen = e2.messages().unwrap().into_iter().find(|m| m.message_id == "n5@acme.io").unwrap();
    assert!(!seen.unread && seen.starred);

    // архив, возврат, своя папка с кириллицей
    let dest = e.move_to(id, "INBOX", &[u5], "archive").await.unwrap();
    let (f, u, unread, starred) = uid(5).unwrap();
    assert_eq!((&f, unread, starred), (&dest, false, true));
    e.move_to(id, &dest, &[u], "inbox").await.unwrap();
    let (f, u, ..) = uid(5).unwrap();
    assert_eq!(f, "INBOX");
    e.move_to(id, "INBOX", &[u], &custom.path).await.unwrap();
    assert_eq!(uid(5).unwrap().0, custom.path);

    // второй клиент видит, что письма во входящих больше нет
    e2.sync(&a2.id, None, |_, _| {}).await.unwrap();
    assert!(!e2.messages().unwrap().iter().any(|m| m.message_id == "n5@acme.io"));

    // удаление насовсем
    let (_, u6, ..) = uid(6).unwrap();
    e.delete(id, "INBOX", &[u6]).await.unwrap();
    e2.sync(&a2.id, None, |_, _| {}).await.unwrap();
    assert!(!e2.messages().unwrap().iter().any(|m| m.message_id == "n6@acme.io"));

    // письмо больше первой порции: в кэше нет тела, оно дочитывается
    let big = [raw_letter(500, ""), "строка\r\n".repeat(20_000).into_bytes()].concat();
    {
        let slot = e.slot(id);
        let mut g = slot.lock().await;
        e.ready(&a, &mut g).await.unwrap().session.append("INBOX", None, None, &big).await.unwrap();
    }
    e.sync(id, None, |_, _| {}).await.unwrap();
    let (_, ub, ..) = uid(500).unwrap();
    assert_eq!(lock(&e.store).raw(id, "INBOX", ub).unwrap(), None);
    assert_eq!(e.raw(id, "INBOX", ub).await.unwrap().len(), big.len());
    assert!(lock(&e.store).raw(id, "INBOX", ub).unwrap().is_some());

    // обрыв связи: следующая операция переподключается сама
    {
        let slot = e.slot(id);
        let mut g = slot.lock().await;
        let c = g.as_mut().unwrap();
        let _ = c.session.logout().await;
    }
    let cached = e.messages().unwrap().len();
    e.sync(id, None, |_, _| {}).await.unwrap();
    assert_eq!(e.messages().unwrap().len(), cached, "a dropped connection must not empty the cache");

    // черновик
    e.save_draft(&Outgoing { account: a.id.clone(), ..letter() }).await.unwrap();
    assert!(e.messages().unwrap().iter().any(|m| m.role == "drafts" && m.subject == "Привет"));
    for x in [d, d2] {
        std::fs::remove_dir_all(x).unwrap();
    }
}

#[tokio::test]
#[ignore = "needs a mail server"]
async fn dovecot_errors_have_kinds() {
    let (e, mut a, d) = live("err", port("GS_TEST_IMAP"), "nobody", "wrong").await;
    let (step, err) = e.probe(&a, "wrong", |_, _| {}).await.unwrap_err();
    assert_eq!((step, err.kind), ("login", "auth"), "{err}");
    a.imap.port = 1;
    assert_eq!(e.probe(&a, "pass", |_, _| {}).await.unwrap_err().1.kind, "network");
    // самоподписанный сертификат не принимаем
    a.imap = Server { host: "localhost".into(), port: port("GS_TEST_IMAPS"), security: Security::Tls };
    let (step, err) = e.probe(&a, "pass", |_, _| {}).await.unwrap_err();
    assert_eq!((step, err.kind), ("connect", "tls"), "{err}");
    a.imap = Server { host: "localhost".into(), port: port("GS_TEST_IMAP"), security: Security::Starttls };
    assert_eq!(e.probe(&a, "pass", |_, _| {}).await.unwrap_err().1.kind, "tls");
    std::fs::remove_dir_all(d).unwrap();
}

#[tokio::test]
#[ignore = "needs a mail server"]
async fn greenmail_send_and_receive() {
    let d = temp("green");
    let e = Engine::open(&d, &d).unwrap();
    let mut a = account();
    a.email = "alex@acme.io".into();
    a.login = "alex".into();
    a.imap.port = port("GS_TEST_MAIL_IMAP");
    a.smtp.port = port("GS_TEST_MAIL_SMTP");
    let a = e.add(a).unwrap();
    e.set_password(&a.id, "pass");
    let steps = std::sync::Mutex::new(vec![]);
    e.probe(&a, "pass", |s, _| steps.lock().unwrap().push(s.to_string())).await.map_err(|(s, x)| format!("{s}: {x}")).unwrap();
    assert_eq!(steps.into_inner().unwrap(), ["connect", "login", "folders", "smtp"]);
    e.sync(&a.id, None, |_, _| {}).await.unwrap();
    let before = e.messages().unwrap().len();

    let patch = d.join("0001-fix.patch");
    std::fs::write(&patch, "From 1\n").unwrap();
    let mut o = Outgoing { account: a.id.clone(), files: vec![patch.to_string_lossy().into()], ..letter() };
    o.to[0].email = "alex@acme.io".into();
    o.bcc.clear();
    // Папки «Отправленные» на сервере нет: письмо уходит, про копию предупреждаем.
    let warning = e.send(&o).await.unwrap();
    assert!(warning.is_some());
    let got = e.sync(&a.id, None, |_, _| {}).await.unwrap();
    assert_eq!((e.messages().unwrap().len(), got.len()), (before + 1, 1));
    assert!(got[0].attachments && got[0].references == ["r@acme.io", "a1@acme.io"]);
    let raw = e.raw(&a.id, "INBOX", got[0].uid).await.unwrap();
    assert_eq!(parse::body(&raw, false).attachments[0].name, "0001-fix.patch");
    std::fs::remove_dir_all(d).unwrap();
}
