// Мок почты для запуска в браузере: учётки, письма и ошибки входа.
// Включается вместе с mockTauri. ?mockMail=empty — без учёток, пароль "wrong" — отказ.
import type { MailAccount, MailBody, MailFolder, MailGitRef, MailMessage, MailOutgoing, MailRole, PendingSend, AttachedFile } from "@/types/mail";
import { MOCK_REPOS, gitstreamCommits } from "./fixtures";

type Args = Record<string, unknown>;
type Emit = (event: string, payload: unknown) => void;
const at = (user: string, domain: string) => `${user}@${domain}.example`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (kind: string, message: string) => ({ kind, message });

const FOLDERS: [string, string, MailRole][] = [["INBOX", "INBOX", "inbox"], ["Sent", "Sent", "sent"], ["Drafts", "Drafts", "drafts"], ["Archive", "Archive", "archive"], ["Junk", "Junk", "spam"], ["Trash", "Trash", "trash"]];
const folders = (extra: string[] = []): MailFolder[] => [...FOLDERS.map(([path, name, role]) => ({ path, name, role })), ...extra.map((n) => ({ path: n, name: n, role: "custom" as const }))];
const server = (host: string, port: number) => ({ host, port, security: "tls" as const });
const account = (id: string, name: string, email: string, color: number): MailAccount => ({
  id, name, email, login: "", sender: "Alex Voronin", provider: "imap", color, imap: server("imap.example", 993), smtp: server("smtp.example", 465), days: 90, notify: true, signature: "Alex",
});

interface Stored extends MailMessage { body: MailBody; attached?: AttachedFile[] }
const outbox = new Map<number, PendingSend & { letter: MailOutgoing }>();
const samplePatch = "Subject: [PATCH] Add Japanese locale\n\ndiff --git a/locales.ts b/locales.ts\n--- a/locales.ts\n+++ b/locales.ts\n@@ -1 +1 @@\n-export const locales = ['en', 'ru'];\n+export const locales = ['en', 'ru', 'ja'];\n";
function samplePdf() {
  const page = "BT /F1 18 Tf 48 740 Td (Release checklist) Tj 0 -42 Td (1. Review changes) Tj 0 -28 Td (2. Run tests) Tj ET";
  return `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> >> endobj
4 0 obj << /Length ${page.length} >> stream
${page}
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Size 6 /Root 1 0 R >>
%%EOF`;
}
const db = { accounts: [] as MailAccount[], folders: new Map<string, MailFolder[]>(), synced: new Map<string, number>(), mail: [] as Stored[], pending: [] as Stored[], uid: 100 };

const P = {
  gh: { name: "GitHub", email: at("notifications", "github") }, maria: { name: "Мария Кузнецова", email: at("maria", "acme") }, dmitry: { name: "Дмитрий Орлов", email: at("dmitry", "acme") },
  ilya: { name: "Илья Петров", email: at("ilya", "acme") }, kenji: { name: "Kenji Watanabe", email: at("kenji", "watanabe") }, mom: { name: "Мама", email: at("mama", "pochta") }, shop: { name: "Маркет", email: at("orders", "market") },
};
const git = (over: Partial<MailGitRef>): MailGitRef => ({ slug: "example-dev/gitstream", host: "github.com", pr: null, issue: null, sha: null, tag: null, url: "https://github.com/example-dev/gitstream", ...over });
const body = (text: string, over: Partial<MailBody> = {}): MailBody => ({ html: null, text, styled: false, blocked_images: 0, attachments: [], inline_patch: false, ...over });

function add(acc: string, id: string, from: { name: string; email: string }, hoursAgo: number, subject: string, b: MailBody, over: Partial<MailMessage> = {}): Stored {
  const role = over.role ?? "inbox";
  const plain = b.text || (b.html ?? "").replace(/<[^>]+>/g, " ");
  return {
    account: acc, folder: FOLDERS.find((f) => f[2] === role)?.[0] ?? "INBOX", role, uid: db.uid++, message_id: `${id}@mock`, references: [], subject, from,
    to: [{ name: "Alex Voronin", email: db.accounts.find((a) => a.id === acc)?.email ?? "" }], cc: [], date: Math.floor(Date.now() / 1000 - hoursAgo * 3600),
    unread: false, starred: false, snippet: plain.replace(/\s+/g, " ").trim().slice(0, 160), attachments: b.attachments.length > 0, automated: from === P.gh || from === P.shop, git: null, ...over, body: b,
  };
}

function seed() {
  const work = account("work", "Acme", at("alex", "acme"), 1), oss = account("oss", "GitStream OSS", at("hello", "gitstream"), 3), home = account("home", "Личное", at("alex.v", "pochta"), 2);
  db.accounts = [work, oss, home];
  for (const a of db.accounts) { db.folders.set(a.id, folders(a.id === "oss" ? ["Рассылки"] : [])); db.synced.set(a.id, Date.now() / 1000 - 300); }
  const commits = gitstreamCommits(), sha = commits[4], me = { name: "Alex Voronin", email: work.email };
  db.mail = [
    add("oss", "pr1", P.gh, 26, "[example-dev/gitstream] Sync assistant (PR #42)", body("", { html: "<p><b>maria-k</b> opened pull request <a href=\"https://github.com/example-dev/gitstream/pull/42\">#42</a>.</p><ul><li>diagnose rejected push</li><li>one-click fixes</li></ul>" }), { git: git({ pr: 42, sha: sha.oid.slice(0, 7) }) }),
    add("oss", "pr2", P.gh, 0.4, "Re: [example-dev/gitstream] Sync assistant (PR #42)", body("", { html: `<p><b>ilya-p</b> approved these changes.</p><pre>- let ttl = 60;\n+ let ttl = cfg.window;</pre><p>LGTM, commit ${sha.short_oid}. <a href="https://github.com/example-dev/gitstream/pull/42">View it on GitHub</a></p>` }), { references: ["pr1@mock"], unread: true, git: git({ pr: 42, sha: sha.oid.slice(0, 7) }) }),
    add("work", "r1", P.dmitry, 5, "Релиз 4.2: план на четверг", body("Коллеги, привет!\n\nСреда, 18:00: code freeze.\nЧетверг, 10:00: выкатка.\n\nЧек-лист во вложении.\n\nДмитрий", { attachments: [{ index: 0, name: "release-checklist.pdf", size: 217088, patch: false }] }), { starred: true, cc: [P.maria, P.ilya] }),
    add("work", "r2", P.maria, 4, "Re: Релиз 4.2: план на четверг", body("e2e упал из-за селектора, чиню. PR будет к вечеру.\n\n22 дек, Дмитрий Орлов:\n> Среда, 18:00: code freeze.\n> Четверг, 10:00: выкатка."), { references: ["r1@mock"] }),
    add("work", "r3", me, 3, "Re: Релиз 4.2: план на четверг", body("Миграцию обновлю сегодня."), { references: ["r1@mock", "r2@mock"], role: "sent", to: [P.dmitry] }),
    add("work", "r4", P.dmitry, 1, "Re: Релиз 4.2: план на четверг", body("Отлично, план без изменений.\n\nСсылка на доску: https://board.example/42."), { references: ["r1@mock", "r2@mock", "r3@mock"], unread: true }),
    add("oss", "k1", P.kenji, 7, "Contributing: Japanese locale", body("Hi Alex!\n\nThe first patch is attached. Is useI18n ready for a third language?\n\nKenji", { attachments: [{ index: 0, name: "0001-i18n-add-ja-dictionary.patch", size: 14336, patch: true }] }), { unread: true, git: git({}) }),
    add("oss", "n1", P.gh, 50, "[other/project] Release v3.0", body("Release v3.0 published."), { git: git({ slug: "other/project", tag: "v3.0", url: "https://github.com/other/project/releases/tag/v3.0" }) }),
    add("home", "m1", P.mom, 6, "Новый год", body("Лёша, вы приедете 31-го?"), { unread: true }),
    add("home", "s1", P.shop, 30, "Заказ доставлен", body("Заказ ждёт вас. Код получения: 4821. https://market.example/orders", { html: "<table bgcolor=\"#ffffff\" width=\"100%\"><tr><td style=\"color: #222222; padding: 12px\"><h2 style=\"color: #d02c2c\">Заказ ждёт вас</h2><p>Код получения: <b>4821</b></p><a href=\"https://market.example/orders\" style=\"font-size:0\"><img width=\"235\" height=\"56\" alt=\"Посмотреть заказ\"></a><img width=\"300\" height=\"44\"></td></tr></table>", styled: true, blocked_images: 2 })),
    add("home", "sp1", { name: "Prize", email: at("win", "prize") }, 40, "Вы выиграли", body("Подтвердите получение приза."), { role: "spam", unread: true, automated: true }),
    ...Array.from({ length: 40 }, (_, i) => add(["work", "oss", "home"][i % 3], `old${i}`, [P.ilya, P.maria, P.kenji][i % 3], 80 + i * 19, ["Ревью очереди", "Notes from the call", "Схема биллинга"][i % 3] + ` ${i + 1}`, body("Короткая заметка.\n\nСпасибо!"))),
  ];
  db.pending = [add("work", "new1", P.maria, 0, "Починила e2e", body("Селектор поправила, CI зелёный."), { unread: true })];
}

const list = (a: Args) => db.mail.filter((m) => m.account === a.account && m.folder === a.folder && (a.uids as number[]).includes(m.uid));
const strip = ({ body: _b, attached: _files, ...m }: Stored): MailMessage => m;

export function mergeMockAccounts(incoming: MailAccount[]) {
  return [...new Map([...db.accounts, ...incoming].map(a => [a.id, a])).values()];
}

export function installMockMail(params: URLSearchParams) {
  if (params.get("mockMail") !== "empty") seed();
  const imported = sessionStorage.getItem("mockSettingsImport");
  if (imported) db.accounts = JSON.parse(imported).accounts;
}

/** undefined — команда не почтовая. */
let revision = 0;
let snapshot = new Map<string, string>();
let folderList = "";
export async function handleMail(cmd: string, a: Args, emit: Emit): Promise<unknown> {
  switch (cmd) {
    case "mail_accounts": return db.accounts.map((x) => ({ ...x, folders: db.folders.get(x.id) ?? [], synced_at: db.synced.get(x.id) ?? null }));
    case "mail_cache_limit": return null;
    case "mail_notify": return false;
    case "mail_clear_badge":
    case "mail_badge":
    case "mail_idle": return null;
    case "mail_changes": {
      const current = new Map<string, string>();
      const revisit = new Set(((a.revisit ?? []) as unknown[]).map(k => JSON.stringify(k)));
      const updates = [...db.mail].sort((x, y) => y.date - x.date).map(strip).filter(m => {
        const key = JSON.stringify([m.account, m.folder, m.uid]);
        const data = JSON.stringify(m);
        current.set(key, data);
        return a.after == null || revisit.has(key) || snapshot.get(key) !== data;
      });
      const removed = [...snapshot.keys()].filter(k => !current.has(k)).map(k => JSON.parse(k));
      snapshot = current;
      const next = JSON.stringify([...db.folders]);
      const foldersChanged = folderList !== next;
      folderList = next;
      return { updates, removed, revision: ++revision, synced: Object.fromEntries(db.synced), foldersChanged };
    }
    case "mail_google_login":
      await sleep(350);
      if (location.search.includes("mockGoogle=config") && !a.importClient) throw fail("googleConfig", "Missing client");
      return "alex.test@gmail.com";
    case "mail_google_cancel": return null;
    case "mail_google_reconnect": {
      const account = db.accounts.find((x) => x.id === a.id);
      if (account) account.auth = "google";
      return true;
    }
    case "mail_probe": {
      const acc = a.account as MailAccount;
      for (const [step, detail] of [["connect", `${acc.imap.host}:${acc.imap.port}`], ["login", acc.email], ["folders", "7"], ["smtp", `${acc.smtp.host}:${acc.smtp.port}`]]) {
        await sleep(350);
        if (step === "login" && a.password === "wrong") throw { step, ...fail("auth", "[AUTHENTICATIONFAILED] Invalid credentials") };
        emit("mail_probe", { run: a.run, step, detail });
      }
      return null;
    }
    case "mail_add_account": {
      const acc = { ...(a.account as MailAccount), id: `new${db.accounts.length}` };
      db.accounts.push(acc);
      return { account: acc, password_saved: true };
    }
    case "mail_set_default_days":
      for (const x of db.accounts) if (x.inherit_days ?? x.days === 90) {
        x.inherit_days = true;
        x.days = Number(a.days);
      }
      return null;
    case "mail_update_account": db.accounts = db.accounts.map((x) => (x.id === (a.account as MailAccount).id ? (a.account as MailAccount) : x)); return null;
    case "mail_set_password": await sleep(300); if (a.password === "wrong") throw fail("auth", "Invalid credentials"); return true;
    case "mail_remove_account": db.accounts = db.accounts.filter((x) => x.id !== a.id); db.mail = db.mail.filter((m) => m.account !== a.id); return null;
    case "mail_sync": {
      const id = String(a.account);
      if (!db.folders.has(id)) {
        db.folders.set(id, folders());
        for (let i = 0; i < 6; i++) {
          await sleep(250);
          db.mail.push(add(id, `${id}-${i}`, [P.kenji, P.ilya, P.maria][i % 3], i * 9 + 1, `Письмо ${i + 1}`, body("Текст письма."), { unread: i < 2 }));
          emit("mail_sync", { account: id, done: i + 1, total: 6 });
        }
        db.synced.set(id, Date.now() / 1000);
        return [];
      }
      await sleep(500);
      const first = db.synced.get(`${id}:once`);
      db.synced.set(id, Date.now() / 1000);
      db.synced.set(`${id}:once`, 1);
      if (!first) return [];
      const fresh = db.pending.filter((m) => m.account === id);
      db.pending = db.pending.filter((m) => m.account !== id);
      db.mail.push(...fresh);
      return fresh.map(strip);
    }
    case "mail_search": return db.mail.flatMap(m => {
      const names = m.body.attachments.map(f => f.name.toLowerCase());
      const text = m.body.text.toLowerCase();
      const hits = (a.terms as string[]).filter(term => term.startsWith("filename:")
        ? names.some(n => n.includes(term.slice(9))) : text.includes(term) || names.some(n => n.includes(term)));
      return hits.length ? [[m.account,m.folder,m.uid,hits]] : [];
    });
    case "mail_attachment": {
      const m = db.mail.find(x => x.account === a.account && x.folder === a.folder && x.uid === a.uid && x.message_id === a.messageId);
      const file = m?.body.attachments.find(f => f.index === a.index);
      if (!file) throw fail("input", "Missing file");
      return m?.attached?.[file.index] ?? { name: file.name, data: btoa(file.patch ? samplePatch : samplePdf()) };
    }
    case "mail_enqueue": {
      const id = db.uid++;
      const letter = JSON.parse(JSON.stringify(a.letter)) as MailOutgoing;
      outbox.set(id, { id, letter, status: "waiting", account: letter.account, subject: letter.subject,
        due: Math.max(Number(a.due), Date.now() + 10000), draft: a.draft as PendingSend["draft"] });
      return id;
    }
    case "mail_outbox": return Array.from(outbox.values(), ({ letter: _l, ...o }) => o).sort((a,b) => a.due-b.due);
    case "mail_pause_send": {
      const o = outbox.get(Number(a.id));
      if (!o || o.status !== "waiting") throw fail("input", "Not available");
      o.status = "paused";
      return null;
    }
    case "mail_cancel_send": {
      const o = outbox.get(Number(a.id));
      if (!o || o.status === "sending") throw fail("input","Not available");
      outbox.delete(o.id);
      return o.letter;
    }
    case "mail_deliver": {
      const o = outbox.get(Number(a.id));
      if (!o || o.status !== "waiting" || o.due > Date.now()) throw fail("input","Not due");
      o.status = "sending";
      try {
        await handleMail("mail_send", {letter:o.letter}, emit);
        outbox.delete(o.id);
        return null;
      } catch (e) { o.status = "failed"; throw e; }
    }
    case "mail_body": {
      await sleep(80);
      const m = db.mail.find((x) => x.account === a.account && x.folder === a.folder && x.uid === a.uid);
      if (!m) throw fail("server", "This message is no longer on the server");
      const b = { ...m.body, text: m.body.text || m.snippet };
      if (a.allowImages && b.blocked_images && b.html) {
        b.html = b.html.replace(/<img [^>]+alt="Посмотреть заказ">/, '<span style="font-size:14px">Посмотреть заказ</span>')
          .replace('<img width="300" height="44">', '<img src="/icon.png" width="36" alt="Магазин">');
        b.blocked_images = 0;
      }
      return b;
    }
    case "mail_set_flags": for (const m of list(a)) { if (a.seen !== null) m.unread = !a.seen; if (a.flagged !== null) m.starred = !!a.flagged; } return null;
    case "mail_move": {
      await sleep(120);
      const f = db.folders.get(String(a.account))!.find((x) => x.path === a.target || x.role === a.target)!;
      for (const m of list(a)) { m.folder = f.path; m.role = f.role; m.uid = db.uid++; }
      return f.path;
    }
    case "mail_delete": { const gone = new Set(list(a)); db.mail = db.mail.filter((m) => !gone.has(m)); return null; }
    case "mail_send":
    case "mail_save_draft": {
      const l = a.letter as MailOutgoing;
      await sleep(250);
      if (l.subject === "offline") throw fail("network", "Connection refused");
      const acc = db.accounts.find((x) => x.id === l.account)!;
      const attached = [...l.attached, ...l.files.map(f => ({ name: f.split("/").pop()!, data: btoa(samplePatch) }))];
      const attachments = attached.map(({name}, index) => ({ index, name, size: 3000, patch: name.endsWith(".patch") }));
      const b = body(l.text, { html: l.html, bcc: cmd === "mail_send" ? [] : l.bcc, attachments });
      const stored = add(l.account, `out${db.uid}`, { name: acc.sender, email: acc.email }, 0, l.subject, b,
        { role: cmd === "mail_send" ? "sent" : "drafts", to: l.to, cc: l.cc, references: l.references });
      db.mail.push({ ...stored, attached });
      return null;
    }
    case "mail_save_attachment": return a.path ?? "/home/dev/Downloads/file";
    case "mail_apply_patch": return gitstreamCommits()[0].oid;
    case "mail_format_patch": return `/tmp/gitstream-patch/0001-${String(a.oid).slice(0, 7)}.patch`;
    case "mail_repo_slugs": return (a.paths as string[]).map((path) => ({ path, host: "github.com", slug: `example-dev/${MOCK_REPOS.find((r) => r.path === path)?.name ?? path.split("/").pop()}` }));
  }
  return undefined;
}
