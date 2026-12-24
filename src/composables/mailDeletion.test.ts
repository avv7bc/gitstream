import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MailMessage } from "@/types/mail";

const { invoke, toast } = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock("./useProgress", () => ({ invoke }));
vi.mock("./useToast", () => ({ showMailToast: toast }));

const letter: MailMessage = {
  account: "work", folder: "INBOX", role: "inbox", uid: 1, message_id: "one", references: [], subject: "Letter",
  from: { name: "Ann", email: "ann@example.org" }, to: [], cc: [], date: 1, unread: false, starred: false,
  snippet: "", attachments: false, automated: false, git: null,
};
const trashed: MailMessage = { ...letter, folder: "Trash", role: "trash", uid: 11 };
const next = { ...letter, uid: 2, message_id: "two", subject: "Next", date: 0 };
const changes = (updates: MailMessage[], removed: MailMessage[] = []) => ({
  revision: 1, updates, removed: removed.map(m => [m.account, m.folder, m.uid]), synced: {},
});

async function mailbox(...messages: MailMessage[]) {
  const mail = (await import("./useMail")).useMail();
  invoke.mockResolvedValueOnce([]).mockResolvedValueOnce(changes(messages));
  await mail.reload();
  mail.openAccount("work");
  return mail;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  invoke.mockReset();
  toast.mockReset();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("переносит в корзину только письма открытой папки, без уведомления, и отменяет по новому UID", async () => {
  const sent: MailMessage = { ...next, folder: "Sent", role: "sent", references: ["one"] };
  const oldCopy = { ...trashed, uid: 10 };
  const mail = await mailbox(letter, sent, oldCopy);
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([trashed], [letter]));
  await mail.trash(mail.threads.value[0]);
  expect(invoke).toHaveBeenCalledWith("mail_move", { account: "work", folder: "INBOX", uids: [1], target: "trash" });
  expect(mail.threads.value).toHaveLength(0);
  expect(toast).not.toHaveBeenCalled();
  expect(mail.lastMove.value?.subject).toBe(letter.subject);
  invoke.mockResolvedValueOnce("INBOX").mockResolvedValueOnce(changes([{ ...letter, uid: 3 }], [trashed]));
  await mail.undoMove();
  expect(invoke).toHaveBeenCalledWith("mail_move", { account: "work", folder: "Trash", uids: [11], target: "INBOX" });
  expect(mail.threads.value[0].last.uid).toBe(3);
  expect(mail.lastMove.value).toBeUndefined();
});

it("не возвращает удаляемое письмо при обновлении флагов и восстанавливает его при отказе сервера", async () => {
  const mail = await mailbox(letter, next);
  const thread = mail.threads.value[0];
  mail.openThread(thread);
  let rejectMove!: () => void;
  invoke.mockImplementationOnce(() => new Promise((_, reject) => { rejectMove = () => reject(new Error("offline")); }));
  const moving = mail.trash(thread);
  expect(mail.selectedThread.value?.last.uid).toBe(next.uid);
  invoke.mockResolvedValueOnce(changes([{ ...letter, starred: true }]));
  await mail.reload();
  expect(mail.threads.value.map(t => t.last.uid)).toEqual([next.uid]);
  invoke.mockResolvedValueOnce(changes([letter]));
  rejectMove();
  await moving;
  expect(mail.threads.value.map(t => t.last.uid)).toEqual([1, 2]);
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
  expect(mail.lastMove.value).toBeUndefined();
});

it("удаляет насовсем только из корзины и убирает недоступную отмену", async () => {
  const mail = await mailbox(letter);
  await mail.deleteForever(mail.threads.value[0]);
  expect(invoke).not.toHaveBeenCalledWith("mail_delete", expect.anything());
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([trashed], [letter]));
  await mail.trash(mail.threads.value[0]);
  mail.openFolder("trash");
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(changes([], [trashed]));
  await mail.deleteForever(mail.threads.value[0]);
  expect(invoke).toHaveBeenCalledWith("mail_delete", { account: "work", folder: "Trash", uids: [11] });
  expect(mail.threads.value).toHaveLength(0);
  expect(mail.lastMove.value).toBeUndefined();
  expect(toast).not.toHaveBeenCalled();
});

it("после нескольких удалений предлагает отменить последнее и скрывает кнопку через 7 секунд", async () => {
  const mail = await mailbox(letter, next);
  for (const m of [letter, next]) {
    const moved = { ...trashed, uid: m.uid + 10, message_id: m.message_id, subject: m.subject };
    invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([moved], [m]));
    await mail.trash(mail.threads.value[0]);
  }
  expect(toast).not.toHaveBeenCalled();
  expect(mail.lastMove.value?.subject).toBe(next.subject);
  vi.advanceTimersByTime(7000);
  expect(mail.lastMove.value).toBeUndefined();
});

it("не выполняет подтверждённое удаление, если за время подтверждения номер заняло другое письмо", async () => {
  const mail = await mailbox(trashed);
  mail.openFolder("trash");
  const thread = mail.threads.value[0];
  invoke.mockResolvedValueOnce(changes([{ ...trashed, message_id: "new" }]));
  await mail.reload();
  await mail.deleteForever(thread);
  expect(invoke).not.toHaveBeenCalledWith("mail_delete", expect.anything());
  expect(mail.threads.value[0].last.message_id).toBe("new");
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
});

it("не предлагает отмену перемещения из другого ящика", async () => {
  const mail = await mailbox(letter);
  const archived: MailMessage = { ...letter, folder: "Archive", role: "archive", uid: 3 };
  invoke.mockResolvedValueOnce("Archive").mockResolvedValueOnce(changes([archived], [letter]));
  await mail.archive(mail.threads.value[0]);
  expect(toast).not.toHaveBeenCalled();
  expect(mail.lastMove.value?.subject).toBe(letter.subject);
  mail.openAccount("home");
  expect(mail.lastMove.value).toBeUndefined();
  mail.openAccount("work");
  expect(mail.lastMove.value?.subject).toBe(letter.subject);
});
