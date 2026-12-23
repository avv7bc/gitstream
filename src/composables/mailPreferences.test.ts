import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MailMessage } from "@/types/mail";
import { parseMailPreferences } from "@/utils/mailPreferences";

const { invoke, toast } = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock("./useProgress", () => ({ invoke }));
vi.mock("./useToast", () => ({ showMailToast: toast }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const accounts = [{ id: "work", notify: true }, { id: "home", notify: true }];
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
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "mail_accounts") return [...accounts];
    if (cmd === "mail_messages") return letters;
    if (cmd === "mail_sync") return [letters[0]];
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("preserves old appearance choices and defaults to private images on malformed preferences", () => {
  const p = parseMailPreferences('{"density":"compact","context":false,"minutes":-1,"images":true,"trusted":42}');
  expect(p).toMatchObject({ density: "compact", context: false, minutes: 5, threaded: true, images: "ask", trusted: [] });
  expect(parseMailPreferences("{")).toEqual(parseMailPreferences(null));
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
  expect(toast).toHaveBeenCalledOnce();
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
  invoke.mockResolvedValueOnce([...accounts, { id: "other" }]);
  await mail.reload();
  mail.openAccount("work");
  mail.toggleAccount("home");
  await mail.syncSelection();
  expect(calls("mail_sync")).toEqual(["work", "home"]);
});
