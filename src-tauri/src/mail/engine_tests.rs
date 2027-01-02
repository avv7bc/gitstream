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
    assert!(e.slot(id).lock().await.as_ref().unwrap().qresync);
    assert!(lock(&e.store).checkpoint(id, "INBOX").unwrap().modseq.is_some());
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
    e.sync_with(id, None, &SyncOptions { full: true, ..Default::default() }, |_, _| {}).await.unwrap();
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

    // Корзина, восстановление и окончательное удаление. Сверяемся со вторым клиентом.
    let (_, u7, ..) = uid(7).unwrap();
    let trash = e.move_to(id, "INBOX", &[u7], "trash").await.unwrap();
    let (path, in_trash, ..) = uid(7).unwrap();
    assert_eq!(path, trash);
    e2.sync(&a2.id, Some(&trash), |_, _| {}).await.unwrap();
    let other_has = |folder: &str| e2.messages().unwrap().iter().any(|m| m.folder == folder && m.message_id == "n7@acme.io");
    assert!(other_has(&trash));
    e.move_to(id, &trash, &[in_trash], "inbox").await.unwrap();
    let (path, restored, ..) = uid(7).unwrap();
    assert_eq!(path, "INBOX");
    e2.sync(&a2.id, Some("INBOX"), |_, _| {}).await.unwrap();
    assert!(other_has("INBOX"));
    e.move_to(id, "INBOX", &[restored], "trash").await.unwrap();
    e.delete(id, &trash, &[uid(7).unwrap().1]).await.unwrap();
    e2.sync(&a2.id, Some("INBOX"), |_, _| {}).await.unwrap();
    e2.sync(&a2.id, Some(&trash), |_, _| {}).await.unwrap();
    assert!(!other_has(&trash) && !other_has("INBOX"));

    // Очистка папки: все письма сразу находятся в корзине под новыми номерами.
    let batch: Vec<u32> = (20..80).map(|n| uid(n).unwrap().1).collect();
    e.move_to(id, "INBOX", &batch, "trash").await.unwrap();
    e2.sync(&a2.id, Some(&trash), |_, _| {}).await.unwrap();
    for n in 20..80 {
        let (path, u, ..) = uid(n).unwrap();
        assert_eq!(path, trash);
        assert!(e2.messages().unwrap().iter().any(|m| m.folder == trash && m.uid == u && m.message_id == format!("n{n}@acme.io")));
    }
    let batch: Vec<u32> = (20..80).map(|n| uid(n).unwrap().1).collect();
    e.delete(id, &trash, &batch).await.unwrap();
    e2.sync(&a2.id, Some(&trash), |_, _| {}).await.unwrap();
    assert!(!e2.messages().unwrap().iter().any(|m| m.folder == trash));

    // удаление насовсем
    let (_, u6, ..) = uid(6).unwrap();
    e.delete(id, "INBOX", &[u6]).await.unwrap();
    e2.sync(&a2.id, None, |_, _| {}).await.unwrap();
    assert!(!e2.messages().unwrap().iter().any(|m| m.message_id == "n6@acme.io"));

    // Устаревший номер из пересозданной папки может указывать на другое письмо.
    let (_, u8, ..) = uid(8).unwrap();
    {
        let st = lock(&e.store);
        let validity = st.checkpoint(id, "INBOX").unwrap().validity.unwrap();
        st.check_validity(id, "INBOX", validity.wrapping_add(1)).unwrap();
        st.insert(id, "INBOX", u8, &parse::meta(&raw_letter(800, "")), now(), false, false, None, None).unwrap();
    }
    assert_eq!(e.delete(id, "INBOX", &[u8]).await.unwrap_err().kind, "folderChanged");
    assert_eq!(e.move_to(id, "INBOX", &[u8], "trash").await.unwrap_err().kind, "folderChanged");
    e.sync(id, Some("INBOX"), |_, _| {}).await.unwrap();
    assert_eq!(uid(8).unwrap().1, u8);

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
    let file = AttachedFile { name: "test.txt".into(), data: "QQ==".into() };
    let draft = Outgoing { account: a.id.clone(), attached: vec![file], ..letter() };
    e.save_draft(&draft).await.unwrap();
    let saved = e.messages().unwrap().into_iter().find(|m| m.role == "drafts" && m.subject == "Привет").unwrap();
    let raw = e.raw(id, &saved.folder, saved.uid).await.unwrap();
    assert_eq!(parse::body(&raw, false).bcc, draft.bcc);
    assert_eq!(parse::attachment(&raw, 0), Some(("test.txt".to_string(), b"A".to_vec())));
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
    smtp::freeze_files(&mut o).unwrap();
    let queued = e.mail_store().enqueue(&o, 1, None).unwrap();
    let outgoing = e.mail_store().claim(queued, 2).unwrap();
    let warning = e.send(&outgoing).await.unwrap();
    e.mail_store().finish_delivery(queued, true).unwrap();
    assert!(e.mail_store().outbox().unwrap().is_empty());
    assert!(warning.is_some());
    let got = e.sync(&a.id, None, |_, _| {}).await.unwrap();
    assert_eq!((e.messages().unwrap().len(), got.len()), (before + 1, 1));
    assert!(got[0].attachments && got[0].references == ["r@acme.io", "a1@acme.io"]);
    let raw = e.raw(&a.id, "INBOX", got[0].uid).await.unwrap();
    assert_eq!(parse::body(&raw, false).attachments[0].name, "0001-fix.patch");
    std::fs::remove_dir_all(d).unwrap();
}

#[tokio::test]
async fn quiet_checks_do_not_list_search_or_fetch_even_after_restart() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (e, a, dir) = live("quiet", listener.local_addr().unwrap().port(), "quiet@acme.io", "pass").await;
    let server = tokio::spawn(async move {
        let mut commands = Vec::new();
        for _ in 0..2 {
            let (socket, _) = listener.accept().await.unwrap();
            let (reader, mut writer) = socket.into_split();
            let mut reader = BufReader::new(reader).lines();
            writer.write_all(b"* OK IMAP ready\r\n").await.unwrap();
            while let Some(line) = reader.next_line().await.unwrap() {
                let (tag, command) = line.split_once(' ').unwrap();
                let reply = match command.split_whitespace().next().unwrap() {
                    "LOGIN" => "",
                    "CAPABILITY" => "* CAPABILITY IMAP4rev1\r\n",
                    "LIST" => "* LIST () \"/\" INBOX\r\n* LIST () \"/\" Archive\r\n",
                    "SELECT" => "* 0 EXISTS\r\n* OK [UIDNEXT 1] Next\r\n* OK [UIDVALIDITY 5] Valid\r\n",
                    "UID" if command.starts_with("UID SEARCH") => "* SEARCH\r\n",
                    _ => panic!("unexpected command: {command}"),
                };
                commands.push(command.to_string());
                writer.write_all(format!("{reply}{tag} OK done\r\n").as_bytes()).await.unwrap();
            }
        }
        commands
    });
    e.sync(&a.id, None, |_, _| {}).await.unwrap();
    e.sync(&a.id, Some("Archive"), |_, _| {}).await.unwrap();
    let base = e.changes(None, &[]).unwrap().revision;
    e.sync(&a.id, None, |_, _| panic!()).await.unwrap();
    let delta = e.changes(Some(base), &[]).unwrap();
    assert!(delta.updates.is_empty() && delta.removed.is_empty() && !delta.folders_changed);
    drop(e);
    let e = Engine::open(&dir, &dir).unwrap();
    e.set_password(&a.id, "pass");
    e.sync_with(&a.id, None, &SyncOptions { scheduled: true, ..Default::default() }, |_, _| panic!()).await.unwrap();
    assert!(lock(&e.conns).values().all(|s| s.try_lock().unwrap().is_none()));
    e.sync(&a.id, None, |_, _| panic!()).await.unwrap();
    drop(e);
    let cmds = server.await.unwrap();
    let times = |prefix: &str| cmds.iter().filter(|cmd| cmd.starts_with(prefix)).count();
    assert_eq!((times("LIST"), times("UID SEARCH"), times("UID FETCH")), (1, 2, 0));
    assert_eq!((times("SELECT \"INBOX\""), times("SELECT \"Archive\"")), (3, 1));
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
#[ignore = "needs a mail server"]
async fn dovecot_idle_flags_vanished_and_offline() {
    let user = format!("idle{}@acme.io", now());
    let (e, a, dir) = live("watch", port("GS_TEST_IMAP"), &user, "pass").await;
    let id = a.id.as_str();
    let (ready, wait) = tokio::sync::oneshot::channel();
    let (changed, mut events) = tokio::sync::mpsc::unbounded_channel();
    let observer = e.watch_inbox(
        id,
        || {
            let _ = ready.send(());
        },
        || {
            let _ = changed.send(());
        },
    );
    let scenario = async {
        wait.await.unwrap();
        let mut other = e.dial(&a).await.unwrap();
        let add = |n| [raw_letter(n, ""), b"plain text\r\n".repeat(4_000)].concat();
        other.session.append("INBOX", None, None, &add(1)).await.unwrap();
        events.recv().await.unwrap();
        e.sync(id, None, |_, _| {}).await.unwrap();
        let uid = e.messages().unwrap()[0].uid;
        assert!(e.cached_raw(id, "INBOX", uid).unwrap().is_none());
        let opts = SyncOptions { offline: true, ..Default::default() };
        e.sync_with(id, Some("INBOX"), &opts, |_, _| {}).await.unwrap();
        assert_eq!(e.cached_raw(id, "INBOX", uid).unwrap().unwrap(), add(1));
        other.session.select("INBOX").await.unwrap();
        wire::command(&mut other.session, &format!("UID STORE {uid} +FLAGS.SILENT (\\Seen \\Flagged)")).await.unwrap();
        let base = e.changes(None, &[]).unwrap().revision;
        e.sync_with(id, Some("INBOX"), &opts, |_, _| panic!()).await.unwrap();
        let flags = e.changes(Some(base), &[]).unwrap();
        assert_eq!(flags.updates.len(), 1);
        assert!(flags.updates[0].starred && !flags.updates[0].unread);
        expunge(&mut other, &uid.to_string()).await.unwrap();
        other.session.append("INBOX", None, None, &add(2)).await.unwrap();
        e.sync_with(id, Some("INBOX"), &opts, |_, _| {}).await.unwrap();
        let delta = e.changes(Some(flags.revision), &[]).unwrap();
        assert_eq!(delta.removed, [(id.to_string(), "INBOX".into(), uid)]);
        assert_eq!(delta.updates.len(), 1);
        assert_eq!(delta.updates[0].message_id, "n2@acme.io");
        // Вложение начинается за пределами превью. Для режима «без вложений»
        // нужно проверить BODYSTRUCTURE, одного фрагмента MIME недостаточно.
        let mixed = format!("Message-ID: <file@acme.io>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n{}\r\n--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=test.bin\r\n\r\n123\r\n--b--\r\n", "a line of text\r\n".repeat(3000));
        other.session.append("INBOX", None, None, mixed.as_bytes()).await.unwrap();
        e.sync_with(id, Some("INBOX"), &opts, |_, _| {}).await.unwrap();
        let file = e.messages().unwrap().into_iter().find(|m| m.message_id == "file@acme.io").unwrap();
        assert!(e.cached_raw(id, "INBOX", file.uid).unwrap().is_none());
        let opts = SyncOptions { attachments: true, ..opts };
        e.sync_with(id, Some("INBOX"), &opts, |_, _| {}).await.unwrap();
        assert_eq!(e.cached_raw(id, "INBOX", file.uid).unwrap().unwrap().len(), mixed.len());
        assert!(e.slot(id).lock().await.as_ref().unwrap().qresync);
    };
    tokio::select! {
        result = observer => panic!("IDLE ended too early: {result:?}"),
        result = tokio::time::timeout(Duration::from_secs(20), scenario) => result.unwrap(),
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn fallback_retries_the_same_uid_range_after_rejection() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (e, a, dir) = live("retry", listener.local_addr().unwrap().port(), "retry@acme.io", "pass").await;
    let server = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let (reader, mut writer) = socket.into_split();
        let mut reader = BufReader::new(reader).lines();
        writer.write_all(b"* OK IMAP ready\r\n").await.unwrap();
        let mut attempt = 0;
        while let Some(line) = reader.next_line().await.unwrap() {
            let (tag, command) = line.split_once(' ').unwrap();
            let reply = match command {
                s if s.starts_with("LOGIN ") => "",
                "CAPABILITY" => "* CAPABILITY IMAP4rev1\r\n",
                s if s.starts_with("LIST ") => "* LIST () \"/\" INBOX\r\n",
                "SELECT \"INBOX\"" => "* 1 EXISTS\r\n* OK [UIDNEXT 13] Next\r\n* OK [UIDVALIDITY 7] Valid\r\n",
                s if s.starts_with("UID SEARCH UID 10:12 SINCE ") => {
                    attempt += 1;
                    if attempt == 1 {
                        writer.write_all(format!("{tag} NO try later\r\n").as_bytes()).await.unwrap();
                        continue;
                    }
                    "* SEARCH 12\r\n"
                }
                s if s.starts_with("UID FETCH 12 ") => "* 1 FETCH (UID 12 FLAGS () RFC822.SIZE 4 BODY[]<0> {4}\r\ntest)\r\n",
                _ => panic!("unexpected command: {command}"),
            };
            writer.write_all(format!("{reply}{tag} OK done\r\n").as_bytes()).await.unwrap();
        }
        attempt
    });
    let id = a.id.as_str();
    {
        let mut st = lock(&e.store);
        st.set_folders(id, &[Folder { path: "INBOX".into(), name: "Inbox".into(), role: "inbox".into() }]).unwrap();
        st.check_validity(id, "INBOX", 7).unwrap();
        st.mark_synced(
            id,
            "INBOX",
            &crate::mail::store::Checkpoint {
                next: Some(10),
                count: Some(0),
                days: Some(a.days),
                checked: Some(now()),
                full: Some(now()),
                flags: Some(now()),
                ..Default::default()
            },
        )
        .unwrap();
    }
    assert_eq!(e.sync(id, None, |_, _| {}).await.unwrap_err().kind, "server");
    assert_eq!(lock(&e.store).checkpoint(id, "INBOX").unwrap().next, Some(10));
    assert_eq!(e.sync(id, None, |_, _| {}).await.unwrap()[0].uid, 12);
    assert_eq!(lock(&e.store).checkpoint(id, "INBOX").unwrap().next, Some(13));
    drop(e);
    assert_eq!(server.await.unwrap(), 2);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn settings_transfer_keeps_local_mail_connection_on_conflict() {
    let dir = tempfile::tempdir().unwrap();
    let open = || Engine::open(dir.path(), dir.path()).unwrap();
    let engine = open();
    let local = engine.add(account()).unwrap();
    let mut imported = local.clone();
    imported.smtp.host = "other.example".into();

    let mut committed = false;
    engine.import_accounts(vec![imported], || {
        committed = true;
        Ok(())
    }).unwrap();

    assert!(committed);
    assert_eq!(open().account(&local.id).unwrap(), local);
}

#[test]
fn settings_transfer_preserves_local_accounts_and_rolls_back() {
    let dir = tempfile::tempdir().unwrap();
    let open = || Engine::open(dir.path(), dir.path()).unwrap();
    let engine = open();
    let old = engine.add(account()).unwrap();
    let mut redirected = old.clone();
    redirected.imap.host = "other.example".into();
    assert!(engine.import_accounts(vec![redirected], || panic!()).is_err());
    let new = Account { id: "0123456789ab".into(), email: "new@example.org".into(), ..account() };
    assert!(engine.import_accounts(vec![new.clone()], || Err("failed".into())).is_err());
    assert!(open().account(&new.id).is_err());
    engine.import_accounts(vec![new.clone()], || Ok(())).unwrap();
    assert_eq!(open().account(&new.id).unwrap(), new);
    assert_eq!(engine.account(&old.id).unwrap(), old);
}
