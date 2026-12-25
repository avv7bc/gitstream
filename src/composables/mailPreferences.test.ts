import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MailMessage } from "@/types/mail";
import { parseMailPreferences } from "@/utils/mailPreferences";

const { invoke, toast } = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock("./useProgress", () => ({ invoke }));
vi.mock("./useToast", () => ({ showMailToast: toast }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const accounts = [{ id: "work", email: "work@example.org", notify: true }, { id: "home", email: "home@example.org", notify: true }];
const letters: MailMessage[] = [1, 2].map(uid => ({
  uid, account: "work", folder: "INBOX", role: "inbox", message_id: String(uid), references: [], unread: true,
  date: uid, from: { name: "Ann", email: "ann@example.org" }, to: [], cc: [], subject: "hello",
  automated: false, starred: false, attachments: false, snippet: "", git: null,
}));
const calls = (command: string) => invoke.mock.calls.filter(([cmd]) => cmd === command).map(([, args]) => args.account);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  toast.mockReset();
  invoke.mockReset().mockImplementation(async (cmd: string, args) => {
    if (cmd === "mail_outbox") return [];
    if (cmd === "mail_accounts") return accounts.map(account => ({ ...account }));
    if (cmd === "mail_changes") return { revision: 1, updates: args.after === null ? letters : [], removed: [], synced: {} };
    if (cmd === "mail_sync") return [letters[0]];
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("loads remote images by default, including in profiles with the old default", () => {
  expect(parseMailPreferences(null).images).toBe("always");
  expect(parseMailPreferences('{"density":"compact"}').images).toBe("always");
  expect(parseMailPreferences('{"images":"always"}').images).toBe("always");
  const upgraded = parseMailPreferences('{"images":"ask","density":"compact"}');
  expect(upgraded).toMatchObject({ images: "always", density: "compact" });
  upgraded.images = "ask";
  expect(parseMailPreferences(JSON.stringify(upgraded)).images).toBe("ask");
});

it("preserves old appearance choices and blocks remote images on malformed preferences", () => {
  const p = parseMailPreferences('{"density":"compact","context":false,"minutes":-1,"images":true,"trusted":42}');
  expect(p).toMatchObject({ density: "compact", context: false, minutes: 5, threaded: true, images: "ask", trusted: [] });
  for (const raw of ["{", "null", "[]", "false"]) {
    expect(parseMailPreferences(raw).images).toBe("ask");
  }
});

it("applies saved startup and background overrides, reschedules once and stops removed timers", async () => {
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ startup: false, background: false, minutes: 2, notify: false,
      schedules: { work: { minutes: 1, startup: true, background: true } } }),
    setItem: vi.fn(),
  });
  const mail = (await import("./useMail")).useMail();
  await mail.start();
  await mail.start();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls("mail_sync")).toEqual(["work", "work", "work"]);
  expect(toast).not.toHaveBeenCalled();
  mail.mailActive.value = true;
  mail.prefs.value.minutes = 1;
  mail.prefs.value.schedules.work.minutes = 0;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls("mail_sync")).toEqual(["work", "work", "work", "home"]);
  mail.prefs.value.auto = false;
  await vi.advanceTimersByTimeAsync(180_000);
  expect(calls("mail_sync")).toHaveLength(4);
  mail.prefs.value.notify = true;
  await mail.sync("work");
  expect(calls("mail_sync")).toHaveLength(5);
  expect(toast).not.toHaveBeenCalled();
  expect(mail.notice.value).toContain("1");
  mail.prefs.value.auto = true;
  await vi.advanceTimersByTimeAsync(0);
  mail.accounts.value = [];
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls("mail_sync")).toHaveLength(5);
});

it("cancels the read delay on navigation and marks only the letter still being read after reload", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.openAccount("work");
  mail.prefs.value.delay = 2;
  mail.openThread(mail.threads.value[0]);
  await vi.advanceTimersByTimeAsync(1500);
  mail.openThread(mail.threads.value[1]);
  await mail.reload();
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls("mail_set_flags")).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls("mail_set_flags")).toEqual(["work"]);
  expect(mail.messages.value.map(m => m.unread)).toEqual([false, true]);
  mail.openThread(mail.threads.value[0]);
  mail.mailActive.value = false;
  await vi.advanceTimersByTimeAsync(3000);
  mail.mailActive.value = true;
  mail.prefs.value.markRead = false;
  mail.openThread(mail.threads.value[0]);
  await vi.advanceTimersByTimeAsync(3000);
  expect(calls("mail_set_flags")).toHaveLength(1);
});

it("uses separate cached bodies for blocked and permitted images", async () => {
  const mail = (await import("./useMail")).useMail();
  invoke.mockImplementation(async (_, args) => ({ blocked_images: args.allowImages ? 0 : 1 }));
  expect((await mail.loadBody(letters[0])).blocked_images).toBe(1);
  expect((await mail.loadBody(letters[0], true)).blocked_images).toBe(0);
  expect((await mail.loadBody(letters[0])).blocked_images).toBe(1);
  expect(calls("mail_body")).toHaveLength(2);
});

it("checks only the inbox on return from Git and keeps the open view", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.accountOf("work")!.folders = [{ role: "inbox", path: "Inbox", name: "Inbox" }];
  mail.openAccount("work");
  mail.openFolder("sent");
  mail.query.value = "release";
  mail.selectedKey.value = "letter";
  mail.mailActive.value = false;

  mail.selectMailSource("work");
  await vi.advanceTimersByTimeAsync(5_000);
  mail.selectMailSource("work"); // Re-clicking the active source is not a switch.
  expect(calls("mail_sync")).toEqual(["work"]);
  expect(invoke).toHaveBeenCalledWith("mail_sync", expect.objectContaining({ account: "work", folder: "Inbox" }));
  expect(mail.folder.value).toBe("sent");
  expect(mail.query.value).toBe("release");
  expect(mail.selectedKey.value).toBe("letter");
});

it("throttles switches for five seconds per inbox, including the combined view", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.selectMailSource("work");
  await vi.advanceTimersByTimeAsync(1_000);
  mail.selectMailSource(null);
  await vi.advanceTimersByTimeAsync(3_999);
  mail.mailActive.value = false;
  mail.selectMailSource("work");
  expect(calls("mail_sync")).toEqual(["work", "home"]);

  await vi.advanceTimersByTimeAsync(1);
  mail.selectMailSource(null);
  expect(calls("mail_sync")).toEqual(["work", "home", "work"]);
});

it("skips a busy or recently checked inbox without delaying the other accounts", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  let finish!: () => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]); }));
  const startup = mail.sync("work", undefined, "startup");
  await vi.advanceTimersByTimeAsync(6_000);
  mail.selectMailSource(null);
  expect(calls("mail_sync")).toEqual(["work", "home"]);
  finish();
  await startup;
  mail.selectMailSource("work");
  await vi.advanceTimersByTimeAsync(0);
  expect(calls("mail_sync")).toEqual(["work", "home"]);
});

it("throttles failed checks on switch but allows an immediate manual retry", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  invoke.mockRejectedValueOnce(new Error("offline"));
  mail.selectMailSource("work");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(mail.syncErrors.value.has("work")).toBe(true);
  mail.mailActive.value = false;
  mail.selectMailSource("work");
  expect(calls("mail_sync")).toEqual(["work"]);
  await mail.syncSelection();
  expect(calls("mail_sync")).toEqual(["work", "work"]);
  expect(mail.syncErrors.value.has("work")).toBe(false);
});

it("checks mail on switch with background checks off and respects manual-only settings", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.prefs.value.background = false;
  mail.prefs.value.schedules.home = { minutes: 0 };
  mail.selectMailSource(null);
  await vi.advanceTimersByTimeAsync(5_000);
  mail.prefs.value.auto = false;
  mail.selectMailSource("work");
  expect(calls("mail_sync")).toEqual(["work"]);
});

it("refreshes the selected mailbox once while a request is pending, then all inboxes after switching", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.openAccount("home");
  const pending = mail.syncSelection();
  expect(mail.syncingSelection.value).toBe(true);
  await mail.syncSelection();
  await pending;
  expect(calls("mail_sync")).toEqual(["home"]);
  expect(mail.syncingSelection.value).toBe(false);

  mail.openAccount(null);
  await mail.syncSelection();
  expect(calls("mail_sync")).toEqual(["home", "work", "home"]);
});

it("limits manual refresh to the mailboxes included in a multi-account filter", async () => {
  const mail = (await import("./useMail")).useMail();
  invoke.mockResolvedValueOnce([...accounts, { id: "other", email: "other@example.org" }]);
  await mail.reload();
  mail.openAccount("work");
  mail.toggleAccount("home");
  await mail.syncSelection();
  expect(calls("mail_sync")).toEqual(["work", "home"]);
});

it("applies only the changed physical copies and preserves the list on quiet checks", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  const first = mail.messages.value;
  await mail.reload();
  expect(mail.messages.value).toBe(first);
  const sent = { ...letters[0], folder: "Sent", role: "sent", date: 3 };
  invoke.mockResolvedValueOnce({ revision: 2, updates: [sent], removed: [], synced: { work: 42 } });
  invoke.mockResolvedValueOnce({ revision: 3, updates: [{ ...letters[0], starred: true }], removed: [], synced: {} });
  await Promise.all([mail.reload(), mail.reload()]);
  expect(mail.messages.value).toHaveLength(3);
  expect(mail.messages.value.map(m => m.starred)).toEqual([false, false, true]);
  expect(mail.accountOf("work")?.synced_at).toBe(42);
  invoke.mockResolvedValueOnce({ revision: 4, updates: [{ ...sent, uid: 30, folder: "Archive" }], removed: [["work", "Sent", 1]], synced: {} });
  await mail.reload();
  expect(mail.messages.value.map(m => m.uid)).toEqual([30, 2, 1]);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "mail_accounts")).toHaveLength(1);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "mail_changes").map(([, args]) => args.after)).toEqual([null, 1, 1, 2, 3]);
});

it("queues a targeted folder check during an inbox refresh and coalesces repeated opens", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.openAccount("work");
  mail.prefs.value.intervals.work = { Projects: 15 };
  const path = { account: "work", path: "Projects" };
  const inbox = mail.sync("work");
  mail.openFolder(path);
  mail.openFolder(path);
  await inbox;
  await vi.advanceTimersByTimeAsync(0);
  mail.openFolder(path);
  const requests = invoke.mock.calls.filter(([cmd]) => cmd === "mail_sync").map(([, args]) => args);
  expect(requests.map(r => r.folder)).toEqual([null, "Projects"]);
  expect(requests[1].options).toMatchObject({ active: ["Projects"], full: false, intervals: { Projects: 15 } });
  await mail.sync("work", "Projects", "full");
  expect([...invoke.mock.calls].reverse().find(([cmd]) => cmd === "mail_sync")?.[1].options.full).toBe(true);
});

it("pauses IDLE for manual accounts and while Git background checks are disabled", async () => {
  const { listen } = await import("@tauri-apps/api/event");
  vi.mocked(listen).mockClear();
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ startup: false, background: false, idle: true, schedules: { home: { minutes: 0 } } }),
    setItem: vi.fn(),
  });
  const mail = (await import("./useMail")).useMail();
  await mail.start();
  expect(calls("mail_idle")).toEqual([]);
  mail.mailActive.value = true;
  await vi.advanceTimersByTimeAsync(0);
  expect(calls("mail_idle")).toEqual(["work"]);
  const receive = vi.mocked(listen).mock.calls.find(([event]) => event === "mail_idle")![1];
  for (let i = 0; i < 3; i++) receive({ event: "mail_idle", payload: "work", id: 1 });
  await vi.advanceTimersByTimeAsync(600);
  expect(calls("mail_sync")).toEqual(["work"]);
  mail.mailActive.value = false;
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "mail_idle").map(([, args]) => args.enabled)).toEqual([true, false]);
  mail.prefs.value.background = true;
  await vi.advanceTimersByTimeAsync(0);
  mail.prefs.value.auto = false;
  await vi.advanceTimersByTimeAsync(0);
  expect(calls("mail_idle")).toEqual(["work", "work", "work", "work"]);
});

it("keeps background alerts available while reading Git and batches them per mailbox", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.prefs.value.notify = true;
  invoke.mockResolvedValueOnce(letters);
  await mail.sync("work");
  expect(toast).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining("2") }));
});

it.each([true, false])("routes a background delivery to the system once, mailActive=%s", async active => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.mailActive.value = active;
  invoke.mockResolvedValueOnce(letters)
    .mockResolvedValueOnce({ revision: 2, updates: [], removed: [], synced: {} })
    .mockResolvedValueOnce(true);
  await mail.sync("work");
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "mail_notify")).toEqual([
    ["mail_notify", { body: "New messages: 2" }],
  ]);
  expect(toast).not.toHaveBeenCalled();
  expect(mail.notice.value).toBeFalsy();
});

it("respects global and per-account settings and ignores messages already read", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.prefs.value.notify = false;
  await mail.sync("work");
  mail.prefs.value.notify = true;
  mail.accountOf("work")!.notify = false;
  await mail.sync("work");
  mail.accountOf("work")!.notify = true;
  invoke.mockResolvedValueOnce([{ ...letters[0], unread: false }]);
  await mail.sync("work");
  expect(calls("mail_notify")).toHaveLength(0);
  expect(toast).not.toHaveBeenCalled();
});

it("falls back to the in-app alert if system notifications fail without failing sync", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  invoke.mockResolvedValueOnce([letters[0]])
    .mockResolvedValueOnce({ revision: 2, updates: [], removed: [], synced: {} })
    .mockRejectedValueOnce(new Error("unsupported"));
  await mail.sync("work");
  expect(calls("mail_notify")).toHaveLength(1);
  expect(toast).toHaveBeenCalledOnce();
  expect(mail.syncErrors.value.size).toBe(0);
});

it("shows only unread inbox messages across mailboxes on the app icon and clears it at zero", async () => {
  const mail = (await import("./useMail")).useMail();
  mail.prefs.value.startup = false;
  mail.prefs.value.notify = false;
  await mail.start();
  await vi.advanceTimersByTimeAsync(0);
  const { trayBadge } = await import("./mailBadge");
  expect(trayBadge.value.count).toBe(2);
  mail.openAccount("home");
  mail.query.value = "nothing";
  const home = { ...letters[0], account: "home" };
  const sent = { ...home, folder: "Sent", role: "sent" };
  const read = { ...home, uid: 3, unread: false };
  invoke.mockResolvedValueOnce({ revision: 2, updates: [home, sent, read], removed: [], synced: {} });
  await mail.reload();
  await mail.reload();
  invoke.mockResolvedValueOnce({ revision: 3, updates: [{ ...home, unread: false }], removed: [], synced: {} });
  await mail.reload();
  invoke.mockResolvedValueOnce({ revision: 4, updates: [], removed: letters.map(m => ["work", "INBOX", m.uid]), synced: {} });
  await mail.reload();
  await vi.advanceTimersByTimeAsync(0);
  expect(trayBadge.value).toEqual({ count: 0, png: null });
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "mail_badge").map(([, args]) => args.count)).toEqual([2, 3, 2, 0]);
  expect(calls("mail_notify")).toHaveLength(0);
});

it("clears the app badge on mark all read and restores it on mark unread without a new delivery", async () => {
  const mail = (await import("./useMail")).useMail();
  mail.prefs.value.startup = false;
  await mail.start();
  await vi.advanceTimersByTimeAsync(0);
  mail.openAccount("work");
  await mail.markAllRead("work");
  expect(mail.unreadTotal.value).toBe(0);
  await mail.toggleUnread(mail.threads.value[0]);
  expect(mail.unreadTotal.value).toBe(1);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "mail_badge").map(([, args]) => args.count)).toEqual([2, 0, 1]);
  expect(calls("mail_notify")).toHaveLength(0);
});

it("clears the badge once on exit and ignores late updates from sync", async () => {
  const mail = (await import("./useMail")).useMail();
  const { clearMailBadge } = await import("./mailBadge");
  mail.prefs.value.startup = false;
  await mail.start();
  await vi.advanceTimersByTimeAsync(0);
  await Promise.all([clearMailBadge(), clearMailBadge()]);
  await mail.markAllRead("work");
  expect(invoke.mock.calls.filter(([cmd]) => cmd.startsWith("mail_") && cmd.endsWith("badge")).map(([cmd]) => cmd))
    .toEqual(["mail_badge", "mail_clear_badge"]);
});

it("checks all accounts from the tray without changing the open view or duplicating a busy check", async () => {
  const mail = (await import("./useMail")).useMail();
  await mail.reload();
  mail.openAccount("home");
  mail.query.value = "release";
  mail.mailActive.value = false;
  const pending = mail.sync("home", undefined, "startup");
  await mail.syncAll();
  await pending;
  expect(calls("mail_sync")).toEqual(["home", "work"]);
  invoke.mockClear();
  await mail.syncAll();
  expect(calls("mail_sync")).toEqual(["work", "home"]);
  expect(mail.mailActive.value).toBe(false);
  expect(mail.query.value).toBe("release");
  expect(mail.selectedAccounts.value.map(a => a.id)).toEqual(["home"]);
});

it("sends a private system reminder in the tray without exposing the subject", async () => {
  const { tools, checkReminders } = await import("./mailTools");
  const { inTray } = await import("./tray");
  inTray.value = true;
  tools.value.reminders.push({ key: "a", account: "work", due: 50, subject: "secret", notified: false });
  checkReminders(50);
  checkReminders(60);
  const notices = invoke.mock.calls.filter(([cmd]) => cmd === "mail_notify");
  expect(notices).toHaveLength(1);
  expect(notices[0][1].body).not.toContain("secret");
});
