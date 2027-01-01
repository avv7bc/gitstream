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

it("считает письма по ящикам и папкам независимо от группировки и поиска", async () => {
  const unread = { ...next, unread: true, references: ["one"] };
  const third = { ...next, uid: 3, message_id: "third" };
  const other = { ...letter, account: "home", unread: true };
  const custom: MailMessage = { ...unread, folder: "News", role: "custom" };
  const mail = await mailbox(letter, unread, third, other, custom, { ...custom, account: "home" });
  mail.query.value = "несуществующая тема";
  expect(mail.inboxCount("work")).toEqual({ total: 3, unread: 1 });
  expect(mail.inboxCount("home")).toEqual({ total: 1, unread: 1 });
  expect(mail.folderCount("inbox")).toEqual({ total: 3, unread: 1 });
  expect(mail.folderCount({ account: "work", path: "News" })).toEqual({ total: 1, unread: 1 });
  expect(mail.folderCount({ account: "home", path: "News" })).toEqual({ total: 0, unread: 0 });
  expect(mail.folderCount("sent")).toEqual({ total: 0, unread: 0 });

  mail.resetFilters();
  expect(mail.folderCount("inbox")).toEqual({ total: 4, unread: 2 });
  expect(mail.folderCount({ account: "home", path: "News" })).toEqual({ total: 1, unread: 1 });

  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(changes([{ ...unread, unread: false }]));
  await mail.setFlags([unread], { unread: false });
  expect(mail.inboxCount("work")).toEqual({ total: 3, unread: 0 });
  expect(mail.folderCount("inbox")).toEqual({ total: 4, unread: 1 });
});

it("переносит в корзину только письма открытой папки, без уведомления, и отменяет по новому UID", async () => {
  const sent: MailMessage = { ...next, folder: "Sent", role: "sent", references: ["one"] };
  const oldCopy = { ...trashed, uid: 10 };
  const mail = await mailbox(letter, sent, oldCopy);
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([trashed], [letter]));
  await mail.trash(mail.threads.value[0]);
  expect(invoke).toHaveBeenCalledWith("mail_move", { account: "work", folder: "INBOX", uids: [1], target: "trash" });
  expect(mail.threads.value).toHaveLength(0);
  expect(mail.inboxCount("work")).toEqual({ total: 0, unread: 0 });
  expect(mail.folderCount("trash")).toEqual({ total: 2, unread: 0 });
  expect(toast).not.toHaveBeenCalled();
  expect(mail.lastMove.value?.subject).toBe(letter.subject);
  invoke.mockResolvedValueOnce("INBOX").mockResolvedValueOnce(changes([{ ...letter, uid: 3 }], [trashed]));
  await mail.undoMove();
  expect(invoke).toHaveBeenCalledWith("mail_move", { account: "work", folder: "Trash", uids: [11], target: "INBOX" });
  expect(mail.threads.value[0].last.uid).toBe(3);
  expect(mail.inboxCount("work")).toEqual({ total: 1, unread: 0 });
  expect(mail.folderCount("trash")).toEqual({ total: 1, unread: 0 });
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

it("excludes filtered-out conversations from the selection and preserves mailbox on clear", async () => {
  const mail = await mailbox(letter, next);
  mail.openThread(mail.threads.value[0]);
  mail.query.value = "Next";
  expect(mail.selectedThread.value).toBeNull();
  mail.clearSearch();
  expect([...mail.accountFilter.value!]).toEqual(["work"]);
});

it("limits a per-message move to the named message, keeping the other two in the thread", async () => {
  const reply = { ...next, references: ["one"] };
  const last = { ...reply, uid: 3, message_id: "third" };
  const mail = await mailbox(letter, reply, last);
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([trashed], [letter]));
  await mail.moveLetter(mail.threads.value[0], letter, "trash");
  expect(invoke).toHaveBeenCalledWith("mail_move", expect.objectContaining({ uids: [1] }));
  expect(mail.threads.value[0].scope.map(m => m.uid).sort()).toEqual([2, 3]);
});

it("selects a range, moves it as a batch and undoes both messages together", async () => {
  const mail = await mailbox(letter, next);
  const [a,b] = mail.threads.value;
  mail.selectRow(a);
  mail.selectRow(b, true);
  expect(mail.checkedThreads.value).toHaveLength(2);
  const second = { ...trashed, uid: 12, message_id: "two" };
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([trashed,second], [letter,next]));
  await mail.moveSelection("trash");
  expect(mail.threads.value).toHaveLength(0);
  invoke.mockResolvedValueOnce("INBOX").mockResolvedValueOnce(changes([letter,next], [trashed,second]));
  await mail.undoMove();
  expect(invoke).toHaveBeenCalledWith("mail_move", expect.objectContaining({ uids: expect.arrayContaining([11,12]) }));
  expect(mail.threads.value).toHaveLength(2);
});

it.each([
  { selected: [1, 2], neighbour: 3 },
  { selected: [1, 3], neighbour: 2 },
  { selected: [3, 4], neighbour: 2 },
  { selected: [0, 1, 2, 3, 4], neighbour: null },
])("после переноса строк $selected в корзину выбирает соседнюю строку $neighbour", async ({ selected, neighbour }) => {
  const messages = Array.from({ length: 5 }, (_, i) => ({
    ...letter, uid: i + 1, message_id: `m${i}`, subject: `S${i}`, date: 5 - i,
  }));
  const mail = await mailbox(...messages);
  for (const i of selected) mail.selectRow(mail.threads.value[i]);
  const removed = selected.map(i => messages[i]);
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([], removed));
  await mail.moveSelection("trash");
  expect(mail.checkedThreads.value).toHaveLength(0);
  expect(mail.selectedThread.value?.last.uid ?? null).toBe(neighbour === null ? null : messages[neighbour].uid);
});

it("restores Bcc and attachments on edit, forwarding only attachments", async () => {
  const draft: MailMessage = { ...letter, role: "drafts", folder: "Drafts", attachments: true };
  const mail = await mailbox(draft);
  const file = { name: "test.txt", data: "QQ==" };
  const bcc = [{ name: "", email: "private@example.org" }];
  invoke.mockResolvedValueOnce({ text: "hello", html: null, attachments: [{index: 0,name:file.name,size:1}], bcc })
    .mockResolvedValueOnce(file);
  await mail.editDraft(draft);
  expect(mail.compose.value).toMatchObject({ bcc, attached: [file] });
  invoke.mockResolvedValueOnce(file);
  await mail.reply(draft, "forward");
  expect(mail.compose.value).toMatchObject({ bcc: [], attached: [file] });
});

it("searches inside downloaded mail and opens the exact message in a conversation", async () => {
  const mail = await mailbox(letter, { ...next, references: ["one"], date: 2 });
  invoke.mockResolvedValueOnce([["work","INBOX",1,["filename:pdf"]]]);
  mail.query.value = "filename:pdf";
  await vi.advanceTimersByTimeAsync(350);
  expect(mail.threads.value).toHaveLength(1);
  mail.openThread(mail.threads.value[0]);
  expect(mail.selectedKey.value).toBe("work\none");
});

it("does not sort existing messages or another account with an incoming rule", async () => {
  const mail = await mailbox(letter, next);
  mail.tools.value.rules.push({ id:"r", name:"A", account:"work", from:"ann@example.org", subject:"", action:"star", enabled:true });
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(changes([{ ...letter, starred:true }]));
  await mail.applyRules([letter, { ...next, account:"home" }]);
  expect(invoke).toHaveBeenCalledWith("mail_set_flags",expect.objectContaining({account:"work",uids:[1],flagged:true}));
  expect(mail.messages.value.filter(m => m.starred).map(m => m.uid)).toEqual([1]);
});

it("keeps a just opened large file searchable even when its MIME is not cached on disk", async () => {
  const mail = await mailbox(letter);
  invoke.mockResolvedValueOnce({ text: "additional search phrase", attachments: [{ name: "big.PDF" }] });
  await mail.loadBody(letter);
  mail.query.value = "additional filename:big.pdf";
  expect(mail.threads.value).toHaveLength(1);
});

it("does not keep a bulk selection when changing filters", async () => {
  const mail = await mailbox(letter, next);
  mail.selectRow(mail.threads.value[0]);
  mail.query.value = "Next";
  await mail.moveSelection("trash");
  expect(invoke).not.toHaveBeenCalledWith("mail_move", expect.anything());
});

it("does not lose an undo window when a second composer is open", async () => {
  const mail = await mailbox(letter);
  const item = { id: 8, account: "work", due: Date.now()+10000, subject: "First", status: "waiting" as const, draft: null };
  mail.accounts.value.push({ id: "work", email: "work@example.org", signature: "" } as typeof mail.accounts.value[number]);
  mail.composeNew();
  const active = mail.compose.value?.id;
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce([{ ...item, status: "paused" }]);
  await mail.cancelSend(item);
  expect(mail.compose.value?.id).toBe(active);
  expect(invoke).toHaveBeenCalledWith("mail_pause_send", { id: 8 });
  expect(mail.nextSend.value).toBeUndefined();
});

it("keeps only unsuccessful rows selected after a partial move between accounts", async () => {
  const personal = { ...next, account: "personal" };
  const mail = await mailbox(letter, personal);
  mail.accountFilter.value = null;
  mail.threads.value.forEach(t => mail.selectRow(t));
  invoke.mockResolvedValueOnce("Trash").mockResolvedValueOnce(changes([trashed], [letter]))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(changes([personal]));
  await mail.moveSelection("trash");
  expect(mail.checkedThreads.value.map(t => t.account)).toEqual(["personal"]);
  expect(mail.lastMove.value?.copies.map(m => m.account)).toEqual(["work"]);
  expect(toast).toHaveBeenCalledTimes(1);
});

it("keeps a scheduled draft intact and takes the user to Outbox", async () => {
  const draft: MailMessage = { ...letter, role: "drafts", folder: "Drafts" };
  const mail = await mailbox(draft);
  mail.folder.value = "drafts";
  mail.outbox.value = [{ id: 8, account: "work", due: Date.now()+10000, subject: draft.subject, status: "waiting", draft }];
  await mail.trash(mail.threads.value[0]);
  expect(invoke).not.toHaveBeenCalledWith("mail_move", expect.anything());
  expect(mail.organizer.value).toBe("outbox");
});

it("notifies once after sleep and clears conditional reminders on an incoming answer", async () => {
  const mail = await mailbox(letter);
  const { checkReminders, resolveReplies } = await import("./mailTools");
  const reminder = { key: "work\none", account: "work", subject: letter.subject, due: 110, notified: false };
  mail.tools.value.reminders.push(reminder, { ...reminder, key: "work\ntwo", ifUnanswered: true });
  const reply = { ...next, references: ["two"] };
  resolveReplies([{ ...reply, account: "home" }, { ...reply, automated: true }]);
  expect(mail.tools.value.reminders).toHaveLength(2);
  resolveReplies([reply]);
  expect(mail.tools.value.reminders.map(x => x.key)).toEqual(["work\none"]);
  checkReminders(109);
  expect(toast).not.toHaveBeenCalled();
  checkReminders(500);
  checkReminders(501);
  expect(toast).toHaveBeenCalledTimes(1);
});

it("recovers a failed autosave after the current editor closes, without replacing that editor", async () => {
  const mail = await mailbox(letter);
  mail.accounts.value.push({ id: "work", email: "work@example.org", signature: "" } as typeof mail.accounts.value[number]);
  mail.composeNew();
  const first = mail.compose.value!;
  mail.composeNew();
  const second = mail.compose.value!;
  mail.recoverCompose({ ...first, html: "<p>unsaved</p>" });
  expect(mail.compose.value?.id).toBe(second.id);
  mail.compose.value = null;
  await vi.advanceTimersByTimeAsync(0);
  expect(mail.compose.value).toMatchObject({ id: first.id, html: "<p>unsaved</p>", restored: true, place: "panel" });
});

it("does not restore stale search hits after another message takes the same UID", async () => {
  const mail = await mailbox(letter);
  invoke.mockResolvedValueOnce([["work","INBOX",1,["filename:pdf"]]]);
  mail.query.value = "filename:pdf";
  await vi.advanceTimersByTimeAsync(350);
  expect(mail.threads.value).toHaveLength(1);
  invoke.mockResolvedValueOnce(changes([{ ...next, uid: 1 }]));
  await mail.reload();
  expect(mail.threads.value).toHaveLength(0);
});

it("выбирает все переписки текущего отбора, включая не показанные на экране", async () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ ...letter, uid: i + 1, message_id: `m${i}`, subject: `S${i}` }));
  const mail = await mailbox(...many, { ...trashed, message_id: "old" });
  mail.selectAll();
  expect(mail.checkedThreads.value).toHaveLength(400);
  mail.query.value = "S399";
  expect(mail.checkedThreads.value).toHaveLength(0);
  mail.selectAll();
  expect(mail.checkedThreads.value.map(t => t.last.uid)).toEqual([400]);
});

it("очищает папку целиком частями, не трогая другие папки и ящики", async () => {
  const many = Array.from({ length: 1100 }, (_, i) => ({ ...letter, uid: i + 1, message_id: `m${i}`, subject: `S${i}` }));
  const mail = await mailbox(...many, { ...letter, account: "home" }, { ...letter, folder: "Sent", role: "sent" });
  invoke.mockResolvedValueOnce([{ id: "work", email: "", folders: [{ path: "INBOX", role: "inbox", name: "INBOX" }] }])
    .mockResolvedValueOnce(changes([]));
  await mail.reload(true);
  mail.query.value = "S5";
  mail.requestClear("inbox");
  expect(mail.clearing.value?.list).toHaveLength(1100);
  // Одно письмо удалили с другого устройства, пока был открыт диалог.
  invoke.mockResolvedValueOnce(changes([], [many[0]]));
  await mail.reload();
  invoke.mockImplementation(async (cmd: string) => cmd === "mail_move" ? "Trash" : changes([]));
  await mail.confirmClear();
  const moves = invoke.mock.calls.filter(c => c[0] === "mail_move").map(c => c[1]);
  expect(moves.map(m => m.uids.length)).toEqual([500, 500, 99]);
  expect(moves.every(m => m.account === "work" && m.folder === "INBOX" && m.target === "trash")).toBe(true);
  expect(mail.clearing.value).toBeNull();
});

it("после отказа сервера не отправляет остальные части той же папки", async () => {
  const many = Array.from({ length: 1100 }, (_, i) => ({ ...letter, uid: i + 1, message_id: `m${i}`, subject: `S${i}` }));
  const mail = await mailbox(...many);
  mail.selectAll();
  invoke.mockImplementation(async (cmd: string) => { if (cmd === "mail_move") throw new Error("offline"); return changes([]); });
  await mail.moveSelection("trash");
  expect(invoke.mock.calls.filter(c => c[0] === "mail_move")).toHaveLength(1);
  expect(mail.checkedThreads.value).toHaveLength(1100);
  expect(toast).toHaveBeenCalledTimes(1);
});

it("очищает корзину насовсем, даже если открыта другая папка", async () => {
  const mail = await mailbox(letter, trashed);
  invoke.mockResolvedValueOnce([{ id: "work", email: "", folders: [{ path: "Trash", role: "trash", name: "Trash" }] }])
    .mockResolvedValueOnce(changes([]));
  await mail.reload(true);
  mail.requestClear("trash");
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(changes([], [trashed]));
  await mail.confirmClear();
  expect(invoke).toHaveBeenCalledWith("mail_delete", { account: "work", folder: "Trash", uids: [11] });
  expect(mail.messages.value.map(m => m.uid)).toEqual([1]);
});

it("waits for draft saving on tray quit and keeps an editor open after a failed save", async () => {
  const mail = await mailbox(letter);
  mail.composeNew();
  const discardHandler = mail.registerComposer(async () => {});
  expect(await mail.closeComposer()).toBe(false);
  expect(mail.compose.value).not.toBeNull();

  const detach = mail.registerComposer(async () => {
    await Promise.resolve();
    mail.compose.value = null;
  });
  discardHandler();
  expect(await mail.closeComposer()).toBe(true);
  detach();
  mail.composeNew();
  expect(await mail.closeComposer()).toBe(false);
});
