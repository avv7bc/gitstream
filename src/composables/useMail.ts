// Почта: учётки, лента всех писем и действия с ними.
// Данные живут в кэше Rust (src-tauri/src/mail); здесь — их копия для показа.
import { computed, ref, shallowRef, triggerRef, watch } from "vue";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@/composables/useProgress";
import { showMailToast } from "@/composables/useToast";
import { useI18n } from "@/composables/useI18n";
import type { MailAccount, MailAccountView, MailBody, MailError, MailFolder, MailMessage, MailOutgoing, MailPerson, AttachedFile, DraftKey } from "@/types/mail";
import {
  buildThreads, escapeHtml, matchSmart, messageKey, replyRecipients, subjectBase, type MailThread, type SmartFilter,
} from "@/utils/mailThreads";
import { parseMailPreferences, scheduleFor, syncWindows } from "@/utils/mailPreferences";

import { watchMailBadge } from "./mailBadge";
import { useMailSearch } from "./mailSearch";
import { createOutbox } from "./mailOutbox";
import { matchesRule, resolveReplies, tools, organizer, showTools, type MailLocation, type SmartFolder } from "./mailTools";

const PREFS_KEY = "gitstream:mail-prefs";

const { i18n, locale } = useI18n();

// --- состояние -------------------------------------------------------------
const accounts = ref<MailAccountView[]>([]);
const cachedMessages = shallowRef<MailMessage[]>([]);
// Во время MOVE/DELETE синхронизация может прислать обновление флагов
// исходного письма. Обновляем кэш, но не возвращаем письмо в ленту.
const removing = ref(new Set<string>());
const messages = computed(() => removing.value.size
  ? cachedMessages.value.filter(m => !removing.value.has(physicalKey(m)))
  : cachedMessages.value);
/** В списке источников выбрана почта. */
const mailActive = ref(false);
/** null — все учётки. */
const accountFilter = ref<Set<string> | null>(null);
/** Роль папки либо конкретная папка: { account, path }. */
const folder = ref<MailLocation>("inbox");
const smart = ref(new Set<SmartFilter>());
const query = ref("");
const selectedKey = ref<string | null>(null);
const syncing = ref(new Map<string, { done: number; total: number }>());
const syncErrors = ref(new Map<string, MailError>());
const loadError = ref<string | null>(null);
const accountsReady = ref(false);
const wizardOpen = ref(false);
let wizardFolder: string | null = null;
const newMailbox = ref<{ account: string; folder: string } | null>(null);
function showWizard(folder: string | null = null) {
  wizardFolder = folder;
  wizardOpen.value = true;
}
const settingsAccount = ref<string | null>(null);
const bodies = shallowRef(new Map<string, MailBody>());

function loadPrefs() {
  try { return parseMailPreferences(localStorage.getItem(PREFS_KEY)); }
  catch { return parseMailPreferences(null); }
}
const prefs = ref(loadPrefs());
watch(prefs, (p) => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}, { deep: true });

// --- производное -----------------------------------------------------------
const myEmails = computed(() => new Set(accounts.value.map((a) => a.email.toLowerCase())));
const accountOf = (id: string) => accounts.value.find((a) => a.id === id);
const selectedAccounts = computed(() => accounts.value.filter(a => !accountFilter.value || accountFilter.value.has(a.id)));
const syncingSelection = computed(() => selectedAccounts.value.some(a => syncing.value.has(a.id)));
const isMine = (m: MailMessage) => myEmails.value.has(m.from.email.toLowerCase());
const laneColor = (id: string) => `var(--lane-${accountOf(id)?.color ?? 1})`;

function inFolder(m: MailMessage): boolean {
  const f = folder.value;
  if (typeof f === "string") return m.role === f && (!accountFilter.value || accountFilter.value.has(m.account));
  return m.account === f.account && m.folder === f.path;
}
const folderThreads = computed(() => buildThreads(messages.value, inFolder, prefs.value.threaded));
const { matches, searching, searchError, invalidate } = useMailSearch(query, cachedMessages,
  m => bodies.value.get(bodyKey(m, false)) ?? bodies.value.get(bodyKey(m, true)));
const snoozed = computed(() => new Set(tools.value.reminders.filter(r => r.snooze && !r.notified).map(r => r.key)));
const threads = computed(() =>
  folderThreads.value.filter(
    (t) => !(folder.value === "inbox" && !query.value.trim() && snoozed.value.has(messageKey(t.last))) &&
      [...smart.value].every((f) => matchSmart(t, f, myEmails.value) || (f === "unread" && t.messages.some(m => messageKey(m) === selectedKey.value))) &&
      (!query.value.trim() || t.messages.some(matches)),
  ),
);
// Команды работают только с видимой строкой.
const selectedThread = computed<MailThread | null>(
  () => (selectedKey.value && threads.value.find((t) => t.messages.some((m) => messageKey(m) === selectedKey.value))) || null,
);
const contact = computed(() => {
  const l = selectedThread.value?.messages ?? [];
  return [...l].reverse().find(m => !isMine(m))?.from ?? l[0]?.to[0] ?? null;
});
const related = computed(() => {
  const th = selectedThread.value;
  const email = contact.value?.email.toLowerCase();
  if (!email || !th) return [];
  return buildThreads(messages.value, m => m.account === th.account && m.from.email.toLowerCase() === email
    && m.role !== "trash" && m.role !== "spam" && (!th.last.git || m.git?.slug === th.last.git.slug && m.git.host === th.last.git.host))
    .filter(x => !x.messages.some(m => th.messages.includes(m))).slice(0, 5);
});
const checked = ref(new Set<string>());
const checkedThreads = computed(() => threads.value.filter(t => checked.value.has(t.key)));
let anchor = "";
let selectionVersion = 0;
function clearSelection() {
  selectionVersion++;
  checked.value.clear();
  anchor = "";
}
watch([folder, accountFilter, smart, query, () => prefs.value.threaded], clearSelection, { flush: "sync" });
function selectRow(t: MailThread, range = false, additive = false) {
  const list = threads.value;
  const from = list.findIndex(x => x.key === anchor);
  const to = list.findIndex(x => x.key === t.key);
  if (to < 0) return;
  selectionVersion++;
  if (range && from >= 0) {
    if (!additive) checked.value.clear();
    for (const x of list.slice(Math.min(from, to), Math.max(from, to) + 1)) checked.value.add(x.key);
  } else {
    if (!checked.value.delete(t.key)) checked.value.add(t.key);
    anchor = t.key;
  }
}
function selectAll() {
  selectionVersion++;
  checked.value = new Set(threads.value.map(t => t.key));
}
type MessageCount = { total: number; unread: number };
const emptyCount: Readonly<MessageCount> = { total: 0, unread: 0 };

function countMessage(counts: Map<string, MessageCount>, key: string, message: MailMessage) {
  let count = counts.get(key);
  if (!count) {
    count = { total: 0, unread: 0 };
    counts.set(key, count);
  }
  count.total++;
  if (message.unread) count.unread++;
}

const inboxCounts = computed(() => {
  const counts = new Map<string, MessageCount>();
  for (const m of messages.value) {
    if (m.role === "inbox") countMessage(counts, m.account, m);
  }
  return counts;
});
const inboxCount = (account: string) => inboxCounts.value.get(account) ?? emptyCount;
const unreadTotal = computed(() => [...inboxCounts.value.values()].reduce((n, count) => n + count.unread, 0));

const folderCounts = computed(() => {
  const counts = new Map<string, MessageCount>();
  const filter = accountFilter.value;
  for (const m of messages.value) {
    if (filter && !filter.has(m.account)) continue;
    const key = m.role === "custom" ? rowKey(m.account, m.folder, 0) : m.role;
    countMessage(counts, key, m);
  }
  return counts;
});
function folderCount(location: MailLocation) {
  const key = typeof location === "string" ? location : rowKey(location.account, location.path, 0);
  return folderCounts.value.get(key) ?? emptyCount;
}
const hasFilters = computed(() => !!accountFilter.value || smart.value.size > 0 || !!query.value.trim());

/** Адресаты для подсказок: с кем уже переписывались. */
const knownPeople = computed(() => {
  const seen = new Map<string, MailPerson>();
  for (const m of messages.value) {
    if (m.role === "spam") continue;
    const list = m.role === "sent" ? [...m.to, ...m.cc] : m.automated ? [] : [m.from];
    for (const p of list) {
      const e = p.email.toLowerCase();
      if (!myEmails.value.has(e) && !seen.get(e)?.name) seen.set(e, p);
    }
  }
  return [...seen.values()];
});

// --- ошибки ----------------------------------------------------------------
export function mailError(e: unknown): MailError {
  if (e && typeof e === "object" && "message" in e) return { kind: "kind" in e ? String(e.kind) : "server", message: String(e.message) };
  return { kind: "server", message: String(e) };
}
/** Понятное объяснение по виду ошибки; технический текст — второй строкой. */
export function explain(e: MailError): string {
  const t = i18n.value.mail.errors as Record<string, string>;
  return t[e.kind] ?? t.server;
}
function fail(title: string, e: unknown) {
  const err = mailError(e);
  showMailToast({ title, text: `${explain(err)}\n${err.message}`, kind: "error", timeout: 12_000 });
}

// --- загрузка и синхронизация ---------------------------------------------
// Один потребитель журнала SQLite. Следующий запрос подтверждает применение
// предыдущей порции, даже если прогресс пришёл сразу от нескольких ящиков.
type Changes = {
  revision: number;
  updates: MailMessage[];
  removed: [string, string, number][];
  foldersChanged: boolean;
  synced: Record<string, number>;
};
let revision: number | null = null;
let loading = Promise.resolve();
const rowKey = (account: string, path: string, uid: number) => JSON.stringify([account, path, uid]);
const physicalKey = (m: MailMessage) => rowKey(m.account, m.folder, m.uid);

function applyChanges(data: Changes, initial: boolean) {
  if (initial) {
    cachedMessages.value = data.updates;
    bodies.value.clear();
  } else if (data.updates.length || data.removed.length) {
    const keys = new Set(data.removed.map(k => rowKey(...k)));
    const ids = new Map(data.updates.map(m => [physicalKey(m), m.message_id]));
    // Флаг прочтения не меняет MIME. Крупное открытое письмо может быть только в памяти.
    const next = cachedMessages.value.filter(old => {
      const key = physicalKey(old);
      if (!keys.has(key) && !ids.has(key)) return true;
      if (keys.has(key) || !old.message_id || old.message_id !== ids.get(key)) {
        invalidate(key);
        bodies.value.delete(key + "\ntrue");
        bodies.value.delete(key + "\nfalse");
      }
      return false;
    });
    cachedMessages.value = next.concat(data.updates).sort((a, b) => b.date - a.date || b.uid - a.uid);
  }
  for (const [id, time] of Object.entries(data.synced)) {
    const a = accountOf(id);
    if (a) a.synced_at = time;
  }
  revision = data.revision;
}

function reload(refreshAccounts = false, retry: MailMessage[] = []) {
  loading = loading.then(async () => {
    const after = revision;
    const revisit = retry.map(m => [m.account, m.folder, m.uid]);
    const [list, changes] = await Promise.all([
      refreshAccounts || after === null ? invoke<MailAccountView[]>("mail_accounts") : null,
      invoke<Changes>("mail_changes", { after, revisit }),
    ]);
    if (changes.foldersChanged && after !== null) accounts.value = await invoke<MailAccountView[]>("mail_accounts");
    else if (list) accounts.value = list;
    applyChanges(changes, after === null);
    accountsReady.value = true;
    loadError.value = null;
  }).catch(e => { loadError.value = mailError(e).message; });
  return loading;
}

type SyncKind = "manual" | "startup" | "scheduled" | "full" | "idle";
const queues = new Map<string, Promise<void>>();
const pending = new Map<string, Promise<void>>();
const lastCheck = new Map<string, number>();
// Для переключения источника учитываем и неудачные попытки. null — проверка ещё идёт.
const lastInboxCheck = new Map<string, number | null>();
const inboxOf = (account: MailAccountView) => account.folders?.find(f => f.role === "inbox");

function activePaths(id: string) {
  return mailActive.value ? foldersFor(folder.value).filter(x => x.account === id).map(x => x.path) : [];
}
async function runSync(id: string, path: string | undefined, kind: SyncKind) {
  const account = accountOf(id);
  if (!account) return;
  const p = prefs.value;
  const schedule = scheduleFor(p, id);
  if (kind === "idle" && !watching.has(id)) return;
  if (kind === "scheduled" && (!schedule.minutes || (!mailActive.value && !schedule.background))) return;
  const active = activePaths(id);
  const options = {
    minutes: schedule.minutes, active, intervals: p.intervals[id] ?? {},
    full: kind === "full", startup: kind === "startup", scheduled: kind === "scheduled", fullHours: p.fullHours,
    offline: p.offline, attachments: p.attachments,
  };
  const inbox = inboxOf(account);
  const checksInbox = !path || path === inbox?.path;
  if (checksInbox) lastInboxCheck.set(id, null);
  syncing.value.set(id, { done: 0, total: 0 });
  try {
    const fresh = await invoke<MailMessage[]>("mail_sync", { account: id, folder: path ?? null, options });
    if (kind !== "scheduled") {
      const paths = path ? [path] : inbox ? [...active, inbox.path] : active;
      for (const f of paths) lastCheck.set(rowKey(id, f, 0), Date.now());
    }
    syncErrors.value.delete(id);
    await reload();
    if (fresh.length) {
      resolveReplies(fresh.filter(m => !isMine(m)));
      await applyRules(fresh);
      const unread = new Set(cachedMessages.value.filter(m => m.role === "inbox" && m.unread).map(physicalKey));
      await announce(id, fresh.filter(m => m.unread && unread.has(physicalKey(m))));
    }
  } catch (e) {
    syncErrors.value.set(id, mailError(e));
    await reload();
  } finally {
    if (checksInbox) lastInboxCheck.set(id, Date.now());
    syncing.value.delete(id);
  }
}

function sync(id: string, path?: string, kind: SyncKind = "manual"): Promise<void> {
  const key = JSON.stringify([id, path, kind]);
  const duplicate = pending.get(key);
  if (duplicate) return duplicate;
  const previous = queues.get(id);
  const run = () => {
    // Во время IDLE-проверки может прийти ещё одно письмо. Оставляем
    // максимум одну следующую проверку, не пропуская последнее событие.
    if (kind === "idle") pending.delete(key);
    return runSync(id, path, kind);
  };
  const task = (previous ? previous.then(run) : run()).finally(() => {
    if (pending.get(key) === task) pending.delete(key);
    if (queues.get(id) === task) queues.delete(id);
  });
  if (kind !== "idle" || previous) pending.set(key, task);
  queues.set(id, task);
  return task;
}

async function syncSelection() {
  if (syncingSelection.value) return;
  await Promise.all(selectedAccounts.value.map(a => sync(a.id)));
}

// Трей относится ко всем ящикам независимо от фильтра в открытой ленте.
async function syncAll() {
  await Promise.all(accounts.value.filter(a => !syncing.value.has(a.id)).map(a => sync(a.id)));
}

async function announce(id: string, fresh: MailMessage[]) {
  const account = accountOf(id);
  if (!fresh.length || !prefs.value.notify || !account?.notify) return;
  const t = i18n.value.mail;
  const summary = t.newMany.replace("{n}", String(fresh.length));
  // На экране блокировки не показываем тему, адрес или содержимое письма.
  const delivered = await invoke<boolean>("mail_notify", { body: summary }).catch(() => false);
  if (delivered || !accountOf(id)) return;
  if (mailActive.value) {
    status(summary);
  } else if (fresh.length > 1) {
    showMailToast({ title: summary, text: account.name, action: { label: t.open, run: () => openAccount(id) } });
  } else {
    const m = fresh[0];
    showMailToast({ title: m.from.name || m.from.email, text: m.subject || t.noSubject, timeout: 10_000, action: { label: t.openLetter, run: () => openMessage(m) } });
  }
}

// Таймер будит планировщик, а срок проверки каждой папки хранится в SQLite.
const timers = new Map<string, { minutes: number; timer: ReturnType<typeof setInterval> }>();
const watching = new Set<string>();
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
function setIdle(id: string, enabled: boolean) {
  if (enabled) watching.add(id);
  else {
    watching.delete(id);
    clearTimeout(idleTimers.get(id));
    idleTimers.delete(id);
  }
  void invoke("mail_idle", { account: id, enabled }).catch(() => watching.delete(id));
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

function updateTimers() {
  const p = prefs.value;
  const wanted = new Map<string, number>();
  const idle = new Set<string>();
  for (const { id, folders } of accounts.value) {
    const schedule = scheduleFor(p, id);
    if (!schedule.minutes) continue;
    const intervals = p.intervals[id] ?? {};
    const inbox = folders?.find(f => f.role === "inbox");
    if (p.idle && (schedule.background || mailActive.value) && (!inbox || intervals[inbox.path] !== 0)) idle.add(id);
    const periods = [schedule.minutes, ...(folders ?? []).map(f => intervals[f.path]).filter(n => n > 0)];
    if (folders?.some(f => f.role === "drafts")) periods.push(15);
    if (folders?.some(f => f.role === "sent")) periods.push(30);
    if (activePaths(id).length) periods.push(5);
    // Например, для 10 минут и 15 минут нужен общий шаг 5 минут.
    wanted.set(id, periods.reduce(gcd));
  }
  for (const id of watching) if (!idle.has(id)) setIdle(id, false);
  for (const id of idle) if (!watching.has(id)) setIdle(id, true);
  for (const [id, running] of timers) {
    if (wanted.get(id) !== running.minutes) {
      clearInterval(running.timer);
      timers.delete(id);
    }
  }
  for (const [id, minutes] of wanted) {
    if (timers.has(id)) continue;
    const timer = setInterval(() => {
      if (mailActive.value || scheduleFor(prefs.value, id).background) void sync(id, undefined, "scheduled");
    }, minutes * 60_000);
    timers.set(id, { minutes, timer });
  }
}

let started = false;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
async function start() {
  if (started) return;
  watch(organizer, tab => { if (tab) mailActive.value = true; });
  started = true;
  watch(() => prefs.value.cacheMb, mb => {
    void invoke("mail_cache_limit", { mb }).catch(e => fail(i18n.value.mail.failed.save, e));
  }, { immediate: true });
  await listen<{ account: string; done: number; total: number }>("mail_sync", ({ payload }) => {
    if (syncing.value.has(payload.account)) syncing.value.set(payload.account, { done: payload.done, total: payload.total });
    reloadTimer ??= setTimeout(() => { reloadTimer = null; void reload(); }, 500);
  });
  await listen<string>("mail_idle", ({ payload: id }) => {
    if (!watching.has(id) || idleTimers.has(id)) return;
    idleTimers.set(id, setTimeout(() => {
      idleTimers.delete(id);
      const inbox = accountOf(id)?.folders?.find(f => f.role === "inbox");
      if (watching.has(id)) void sync(id, inbox?.path, "idle");
    }, 500));
  });
  await reload();
  watchMailBadge(unreadTotal);
  void queue.startOutbox();
  watch([accounts, prefs, mailActive, folder, accountFilter], updateTimers, { deep: true, immediate: true });
  for (const { id } of accounts.value) {
    const schedule = scheduleFor(prefs.value, id);
    if (schedule.minutes && schedule.startup) void sync(id, undefined, "startup");
  }
}

// --- навигация -------------------------------------------------------------
function clearSearch() {
  smart.value = new Set();
  query.value = "";
}
function openSmart(view: SmartFolder) {
  clearSearch();
  accountFilter.value = view.accounts ? new Set(view.accounts) : null;
  openFolder(view.folder);
  query.value = view.query;
  smart.value = new Set(view.filters);
}
function resetFilters() {
  clearSearch();
  accountFilter.value = null;
}
function openAccount(id: string | null) {
  mailActive.value = true;
  resetFilters();
  accountFilter.value = id ? new Set([id]) : null;
  folder.value = "inbox";
  selectedKey.value = null;
}
/** Возврат из Git к тому же источнику сохраняет папку, поиск и открытое письмо. */
function selectMailSource(id: string | null) {
  const filter = accountFilter.value;
  const same = id === null ? filter === null : filter?.size === 1 && filter.has(id);
  if (same && mailActive.value) return;
  if (same) mailActive.value = true;
  else openAccount(id);

  for (const account of selectedAccounts.value) {
    if (!scheduleFor(prefs.value, account.id).minutes) continue;
    const last = lastInboxCheck.get(account.id);
    if (last === null || (last !== undefined && Date.now() - last < 5_000)) continue;
    void sync(account.id, inboxOf(account)?.path);
  }
}
function toggleAccount(id: string) {
  const s = new Set(accountFilter.value ?? []);
  if (s.has(id)) s.delete(id);
  else s.add(id);
  accountFilter.value = s.size && s.size < accounts.value.length ? s : null;
  if (typeof folder.value !== "string") folder.value = "inbox";
}
function toggleSmart(f: SmartFilter) {
  const s = new Set(smart.value);
  if (s.has(f)) s.delete(f);
  else s.add(f);
  smart.value = s;
}
function foldersFor(f: typeof folder.value): { account: string; path: string }[] {
  if (typeof f !== "string") return [f];
  return accounts.value
    .filter((a) => !accountFilter.value || accountFilter.value.has(a.id))
    .flatMap((a) => (a.folders ?? []).filter((x) => x.role === f).map((x) => ({ account: a.id, path: x.path })));
}
function openFolder(f: typeof folder.value) {
  folder.value = f;
  selectedKey.value = null;
  for (const x of foldersFor(f)) {
    const last = lastCheck.get(rowKey(x.account, x.path, 0)) ?? 0;
    if (Date.now() - last > 30_000) void sync(x.account, x.path);
  }
}

let readTimer: ReturnType<typeof setTimeout> | undefined;
function cancelRead() {
  clearTimeout(readTimer);
  readTimer = undefined;
}
watch([mailActive, selectedKey, folder, () => prefs.value.markRead, () => prefs.value.delay, () => prefs.value.threaded],
  cancelRead, { flush: "sync" });

function openThread(t: MailThread, m?: MailMessage) {
  cancelRead();
  clearSelection();
  anchor = t.key;
  const match = query.value.trim() ? [...t.messages].reverse().find(matches) : undefined;
  selectedKey.value = messageKey(m ?? match ?? t.last);
  if (!prefs.value.markRead) return;
  const mark = (current: MailThread) => {
    const unread = current.messages.filter(x => x.unread);
    if (unread.length) void setFlags(unread, { unread: false });
  };
  if (!prefs.value.delay) mark(t);
  else readTimer = setTimeout(() => {
    const current = selectedThread.value;
    if (mailActive.value && current?.key === t.key) mark(current);
  }, prefs.value.delay * 1000);
}
function openMessage(m: MailMessage) {
  mailActive.value = true;
  resetFilters();
  folder.value = m.role === "custom" ? { account: m.account, path: m.folder } : m.role;
  selectedKey.value = messageKey(m);
  const t = selectedThread.value;
  if (t) openThread(t, m);
}

// --- письма ----------------------------------------------------------------
const bodyKey = (m: MailMessage, images: boolean) => `${physicalKey(m)}\n${images}`;
async function loadBody(m: MailMessage, images = false): Promise<MailBody> {
  const k = bodyKey(m, images);
  const hit = bodies.value.get(k);
  if (hit) return hit;
  const b = await invoke<MailBody>("mail_body", { account: m.account, folder: m.folder, uid: m.uid, allowImages: images });
  if (bodies.value.size > 60) bodies.value.clear();
  bodies.value.set(k, b);
  triggerRef(bodies);
  return b;
}

// Номера писем уходят одной строкой команды IMAP, а её длину серверы ограничивают.
const BATCH = 500;
function byFolder(list: MailMessage[]) {
  type Group = { account: string; folder: string; uids: number[] };
  const last = new Map<string, Group>();
  const groups: Group[] = [];
  for (const m of list) {
    const k = `${m.account}\n${m.folder}`;
    let g = last.get(k);
    if (!g || g.uids.length === BATCH) {
      g = { account: m.account, folder: m.folder, uids: [] };
      last.set(k, g);
      groups.push(g);
    }
    g.uids.push(m.uid);
  }
  return groups;
}
function lettersOf(g: { account: string; folder: string; uids: number[] }, list: MailMessage[]) {
  const uids = new Set(g.uids);
  return list.filter(m => m.account === g.account && m.folder === g.folder && uids.has(m.uid));
}
/** Сразу меняет показанное; сервер догоняет. */
function patch(list: MailMessage[], change: Partial<MailMessage>) {
  const set = new Set(list);
  cachedMessages.value = cachedMessages.value.map((m) => (set.has(m) ? { ...m, ...change } : m));
}

async function setFlags(list: MailMessage[], change: { unread?: boolean; starred?: boolean }) {
  patch(list, change);
  try {
    for (const g of byFolder(list)) {
      await invoke("mail_set_flags", { ...g, seen: change.unread === undefined ? null : !change.unread, flagged: change.starred ?? null });
    }
    await reload();
  } catch (e) {
    fail(i18n.value.mail.failed.flags, e);
    await reload(false, list);
  }
}
function toggleStar(t: MailThread) {
  const on = !t.starred;
  return setFlags(on ? [t.last] : t.messages.filter((m) => m.starred), { starred: on });
}
function toggleUnread(t: MailThread) {
  if (t.key === selectedThread.value?.key) cancelRead();
  if (t.unread) return setFlags(t.scope.filter((m) => m.unread), { unread: false });
  if (t.key === selectedThread.value?.key) selectedKey.value = null;
  return setFlags([t.last], { unread: true });
}

function selectNeighbour(t: MailThread) {
  if (t.key !== selectedThread.value?.key) return;
  const i = threads.value.findIndex((x) => x.key === t.key);
  if (i < 0) return;
  const next = threads.value[i + 1] ?? threads.value[i - 1];
  if (next) openThread(next);
  else selectedKey.value = null;
}

interface UndoMove {
  subject: string;
  groups: { from: string; copies: MailMessage[] }[];
  copies: MailMessage[];
}
// За время подтверждения или отмены сервер мог пересоздать папку
// и выдать прежний UID другому письму.
function presentOf(copies: MailMessage[]) {
  const ids = new Map(messages.value.map(m => [physicalKey(m), m.message_id]));
  return copies.filter(copy => ids.get(physicalKey(copy)) === copy.message_id);
}
const copiesPresent = (copies: MailMessage[]) => presentOf(copies).length === copies.length;
const recentMoves = shallowRef<UndoMove[]>([]);
const lastMove = computed(() => recentMoves.value.find(move =>
  (!accountFilter.value || move.copies.every(m => accountFilter.value!.has(m.account))) && copiesPresent(move.copies),
));

function rememberMove(move: UndoMove) {
  recentMoves.value = [move, ...recentMoves.value];
  setTimeout(() => { recentMoves.value = recentMoves.value.filter(x => x !== move); }, 7000);
}
async function undoMove() {
  const move = lastMove.value;
  if (!move) return;
  recentMoves.value = recentMoves.value.filter(x => x !== move);
  try {
    for (const group of move.groups) {
      for (const g of byFolder(group.copies)) await invoke("mail_move", { ...g, target: group.from });
    }
  } catch (e) {
    fail(i18n.value.mail.failed.move, e);
  }
  await reload();
}

/** target — роль или путь папки, null — подтверждённое удаление из корзины.
 *  t — переписка, из которой берутся письма; null — групповая операция. */
async function removeFromFolder(t: MailThread | null, target: string | null, items = t?.scope ?? [], neighbour?: MailThread) {
  const list = items.filter(m => m.role !== target && m.folder !== target);
  if (!list.length || list.some(m => removing.value.has(physicalKey(m)))) return;
  if (target === null && list.some(m => m.role !== "trash")) return;
  const labels = i18n.value.mail;
  if (list.some(isQueuedDraft)) {
    status(labels.work.pendingDraft);
    showTools("outbox");
    return;
  }
  const errorTitle = target === null ? labels.failed.delete : labels.failed.move;
  if (!copiesPresent(list)) {
    showMailToast({ title: errorTitle, text: labels.errors.folderChanged, kind: "error" });
    return;
  }
  if (neighbour) openThread(neighbour);
  else if (!t) {
    clearSelection();
    selectedKey.value = null;
  } else if (items === t.scope || t.scope.length === 1) selectNeighbour(t);
  else if (items.some(m => messageKey(m) === selectedKey.value)) {
    const rest = t.scope.find(m => !items.includes(m));
    selectedKey.value = rest ? messageKey(rest) : null;
  }
  const selection = selectionVersion;
  const failed: MailMessage[] = [];
  let reason: unknown;
  const groups: UndoMove["groups"] = [];
  const refused = new Set<string>();
  for (const m of list) removing.value.add(physicalKey(m));
  for (const g of byFolder(list)) {
    const current = lettersOf(g, list);
    const source = rowKey(g.account, g.folder, 0);
    try {
      // Сервер уже отказал для этой папки: остальные части не отправляем.
      if (refused.has(source)) throw reason;
      if (target === null) {
        await invoke("mail_delete", g);
        await reload();
        continue;
      }
      // Отменять можно только новые копии: в корзине уже может быть
      // другое письмо с таким же Message-ID.
      const ids = new Set(current.map(m => m.message_id).filter(Boolean));
      const matches = (m: MailMessage) => m.account === g.account && ids.has(m.message_id);
      const before = new Set(cachedMessages.value.filter(matches).map(physicalKey));
      const to = await invoke<string>("mail_move", { ...g, target });
      await reload();
      const copies = messages.value.filter(m => m.folder === to && matches(m) && !before.has(physicalKey(m)));
      if (copies.length === g.uids.length) groups.push({ from: g.folder, copies });
    } catch (e) {
      reason ??= e;
      refused.add(source);
      failed.push(...current);
      await reload(false, current);
    } finally {
      for (const m of current) removing.value.delete(physicalKey(m));
    }
  }
  if (groups.length) {
    const copies = groups.flatMap(x => x.copies);
    rememberMove({ subject: t ? t.last.subject : String(copies.length), groups, copies });
  }
  if (failed.length) {
    // Не включаем в повтор новые письма, пришедшие в ту же цепочку за время операции.
    if (!t && selectionVersion === selection) {
      const keys = new Map(failed.map(m => [physicalKey(m), m.message_id]));
      for (const row of threads.value) {
        if (row.scope.every(m => keys.get(physicalKey(m)) === m.message_id)) checked.value.add(row.key);
      }
    }
    fail(t ? errorTitle : errorTitle + " · " + failed.length + "/" + list.length, reason);
  }
}
function moveLetter(t: MailThread, m: MailMessage, target: string | null) {
  if (!t.messages.some(x => physicalKey(x) === physicalKey(m) && x.message_id === m.message_id)) return;
  return removeFromFolder(t, target, [m]);
}
function moveSelection(target: string | null, list = checkedThreads.value) {
  if (!list.length) return;
  let neighbour: MailThread | undefined;
  if (target === "trash") {
    const selected = new Set(list.map(t => t.key));
    const rows = threads.value;
    const first = rows.findIndex(t => selected.has(t.key));
    if (first >= 0) neighbour = rows.find((t, i) => i > first && !selected.has(t.key)) ?? rows[first - 1];
  }
  return removeFromFolder(null, target, list.flatMap(t => t.scope), neighbour);
}
/** Очистка папки, ожидающая подтверждения. Отбор и поиск на неё не влияют. */
const clearing = shallowRef<{ target: MailLocation; list: MailMessage[] } | null>(null);
function lettersIn(target: MailLocation) {
  const paths = new Set(foldersFor(target).map(x => rowKey(x.account, x.path, 0)));
  return messages.value.filter(m => paths.has(rowKey(m.account, m.folder, 0)));
}
function requestClear(target: MailLocation) {
  const list = lettersIn(target);
  if (list.length) clearing.value = { target, list };
}
/** Удаляем только посчитанные в диалоге письма: пришедшие позже остаются. */
async function confirmClear() {
  const request = clearing.value;
  clearing.value = null;
  if (request) await removeFromFolder(null, request.target === "trash" ? null : "trash", presentOf(request.list));
}
async function applyRules(fresh: MailMessage[]) {
  const groups = new Map<string, MailMessage[]>();
  for (const m of fresh) {
    const rule = tools.value.rules.find(r => r.enabled && matchesRule(r, m));
    if (!rule) continue;
    const group = groups.get(rule.action) ?? [];
    group.push(m);
    groups.set(rule.action, group);
  }
  if (!groups.size) return;
  try {
    for (const [action, list] of groups) {
      for (const g of byFolder(list)) {
        const current = lettersOf(g, list);
        if (!copiesPresent(current)) continue;
        if (action === "star" || action === "read") {
          await invoke("mail_set_flags", { ...g, seen: action === "read" ? true : null, flagged: action === "star" ? true : null });
        } else {
          const target = action === "archive" ? "archive" : action.slice(7);
          if (action !== "archive" && !accountOf(g.account)?.folders.some(f => f.role === "custom" && f.path === target)) continue;
          await invoke("mail_move", { ...g, target });
        }
      }
    }
  } catch (e) {
    fail(i18n.value.mail.work.ruleFailed, e);
  }
  await reload();
}
const moveThread = (t: MailThread, target: string) => removeFromFolder(t, target);
const archive = (t: MailThread) => moveThread(t, "archive");
const trash = (t: MailThread) => moveThread(t, "trash");
const deleteForever = (t: MailThread) => removeFromFolder(t, null);

async function markAllRead(id: string) {
  await setFlags(messages.value.filter((m) => m.account === id && m.role === "inbox" && m.unread), { unread: false });
}

// --- учётки ----------------------------------------------------------------
function checkKeyring(saved: boolean) {
  if (!saved) showMailToast({ title: i18n.value.mail.keyringTitle, text: i18n.value.mail.keyringText, kind: "warning", timeout: 0 });
}
async function reconnectGoogle(id: string, flow: string) {
  const saved = await invoke<boolean>("mail_google_reconnect", { id, flow });
  checkKeyring(saved);
  await reload(true);
  syncErrors.value.delete(id);
  if (watching.has(id)) setIdle(id, true);
  void sync(id);
}
async function addAccount(account: MailAccount, password: string, flow: string | null): Promise<string> {
  const r = await invoke<{ account: MailAccount; password_saved: boolean }>("mail_add_account", { account, password, flow });
  if (wizardFolder) newMailbox.value = { account: r.account.id, folder: wizardFolder };
  wizardFolder = null;
  await reload(true);
  openAccount(r.account.id);
  checkKeyring(r.password_saved);
  void sync(r.account.id);
  return r.account.id;
}
function plainAccount(a: MailAccountView): MailAccount {
  const { folders: _f, synced_at: _s, ...rest } = a;
  return rest;
}
const savingDays = ref(false);
async function setDefaultDays(days: number) {
  const period = syncWindows.find(d => d === days);
  if (!period || savingDays.value) return;
  savingDays.value = true;
  try {
    await invoke("mail_set_default_days", { days });
    prefs.value.days = period;
    await reload(true);
  } catch (e) {
    fail(i18n.value.mail.failed.save, e);
  } finally {
    savingDays.value = false;
  }
}
async function updateAccount(a: MailAccountView) {
  await invoke("mail_update_account", { account: plainAccount(a) });
  await reload(true);
}
async function setPassword(id: string, password: string) {
  checkKeyring(await invoke<boolean>("mail_set_password", { id, password }));
  syncErrors.value.delete(id);
  if (watching.has(id)) setIdle(id, true);
  void sync(id);
}
async function removeAccount(id: string) {
  try {
    await queue.refreshOutbox();
    if (queue.outbox.value.some(x => x.account === id || x.draft?.account === id)) {
      showTools("outbox");
      showMailToast({ title: i18n.value.mail.work.pendingAccount, kind: "warning" });
      return;
    }
    await invoke("mail_remove_account", { id });
  } catch (e) {
    fail(i18n.value.mail.failed.remove, e);
    return;
  }
  syncErrors.value.delete(id);
  lastInboxCheck.delete(id);
  tools.value.rules = tools.value.rules.filter(r => r.account !== id);
  tools.value.reminders = tools.value.reminders.filter(r => r.account !== id);
  tools.value.smart = tools.value.smart.filter(v => !v.accounts?.includes(id) && (typeof v.folder === "string" || v.folder.account !== id));
  await queue.refreshOutbox().catch(e => fail(i18n.value.mail.work.outbox, e));
  delete prefs.value.schedules[id];
  delete prefs.value.intervals[id];
  if (accountFilter.value?.has(id)) accountFilter.value = null;
  if (typeof folder.value !== "string" && folder.value.account === id) folder.value = "inbox";
  await reload(true);
}

// --- редактор --------------------------------------------------------------
export interface Compose {
  id: number;
  /** new — отдельное окно, reply — под письмом. */
  place: "panel" | "inline";
  account: string;
  to: MailPerson[];
  cc: MailPerson[];
  bcc: MailPerson[];
  subject: string;
  /** Начальный текст (HTML) и цитата под ним. */
  html: string;
  quote: string;
  inReplyTo: string | null;
  references: string[];
  files: string[];
  attached: AttachedFile[];
  restored?: boolean;
  /** Черновик на сервере, который заменит отправка или новое сохранение. */
  draft: MailMessage | null;
}
const compose = ref<Compose | null>(null);

// Один активный редактор (панель или ответ в ленте). При выходе из трея
// дожидаемся сохранения черновика. Занятый редактор или ошибка отменяют выход.
let leaveComposer: (() => Promise<void>) | undefined;
function registerComposer(leave: () => Promise<void>) {
  leaveComposer = leave;
  return () => { if (leaveComposer === leave) leaveComposer = undefined; };
}
async function closeComposer() {
  if (compose.value) await leaveComposer?.();
  return !compose.value;
}

let composeSeq = 0;
// При переходе между письмами неудачное автосохранение может завершиться
// уже после открытия другого редактора. Не заменяем набираемое письмо.
const recovered: Compose[] = [];
function recoverCompose(c: Compose) {
  const panel: Compose = { ...c, restored: true, place: "panel" };
  if (compose.value) recovered.push(panel);
  else compose.value = panel;
}
watch(compose, current => {
  if (!current && recovered.length) compose.value = recovered.shift()!;
}, { flush: "sync" });

const signatureHtml = (id: string) => {
  const s = accountOf(id)?.signature.trim();
  return s ? `<p>${escapeHtml(s).replace(/\n/g, "<br>")}</p>` : "";
};
function blank(account: string): Compose {
  return { id: ++composeSeq, place: "panel", account, to: [], cc: [], bcc: [], subject: "", html: `<p><br></p>${signatureHtml(account)}`, quote: "", inReplyTo: null, references: [], files: [], attached: [], draft: null };
}
function composeNew(to: MailPerson[] = []) {
  const id = accountFilter.value?.values().next().value ?? selectedThread.value?.account ?? accounts.value[0]?.id;
  if (!id) return;
  compose.value = { ...blank(id), to };
}
async function attachment(m: MailMessage, index: number) {
  return invoke<AttachedFile>("mail_attachment", { account: m.account, folder: m.folder, uid: m.uid, messageId: m.message_id, index });
}
async function attachments(m: MailMessage, body: MailBody) {
  if (body.attachments.reduce((n, a) => n + a.size, 0) > 25 * 1024 * 1024) throw new Error(i18n.value.mail.work.limit);
  const list: AttachedFile[] = [];
  for (const a of body.attachments) list.push(await attachment(m, a.index));
  return list;
}
async function reply(m: MailMessage, kind: "reply" | "all" | "forward") {
  const previous = composeSeq;
  const selection = selectedKey.value;
  let body: MailBody;
  let attached: AttachedFile[] = [];
  try {
    body = await loadBody(m);
    if (kind === "forward") attached = await attachments(m, body);
  } catch (e) {
    fail(i18n.value.mail.failed.open, e);
    return;
  }
  if (composeSeq !== previous || selection !== selectedKey.value) return;
  const t = i18n.value.mail;
  const who = escapeHtml(m.from.name || m.from.email);
  const when = new Date(m.date * 1000).toLocaleString(locale.value === "ru" ? "ru-RU" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
  const original = body.html ?? `<div>${escapeHtml(body.text).replace(/\n/g, "<br>")}</div>`;
  const quote = `<div>${t.wrote.replace("{date}", when).replace("{name}", who)}</div><blockquote style="margin:0 0 0 8px; padding-left:10px; border-left:2px solid #c5cad3">${original}</blockquote>`;
  const people = kind === "forward" ? { to: [], cc: [] } : replyRecipients(m, kind === "all", myEmails.value);
  compose.value = {
    ...blank(m.account),
    ...people, attached,
    place: selectedThread.value?.messages.some(x => messageKey(x) === messageKey(m)) ? "inline" : "panel",
    subject: `${kind === "forward" ? "Fwd" : "Re"}: ${subjectBase(m.subject)}`,
    quote,
    inReplyTo: kind === "forward" ? null : m.message_id || null,
    references: kind === "forward" ? [] : [...m.references, m.message_id].filter(Boolean),
  };
}
async function editDraft(m: MailMessage) {
  if (isQueuedDraft(m)) {
    status(i18n.value.mail.work.pendingDraft);
    showTools("outbox");
    return;
  }
  try {
    const previous = composeSeq;
    const b = await loadBody(m);
    const attached = await attachments(m, b);
    if (previous !== composeSeq) return;
    compose.value = {
      ...blank(m.account), to: m.to, cc: m.cc, bcc: b.bcc ?? [], attached, subject: m.subject, draft: m,
      html: b.html ?? `<p>${escapeHtml(b.text).replace(/\n/g, "<br>")}</p>`,
      inReplyTo: m.references[m.references.length - 1] ?? null, references: m.references,
    };
  } catch (e) {
    fail(i18n.value.mail.failed.open, e);
  }
}
const sameDraft = (d: DraftKey, m: MailMessage) => m.role === "drafts" && m.account === d.account && m.folder === d.folder && m.uid === d.uid && m.message_id === d.message_id;
function isQueuedDraft(m: MailMessage) {
  return m.role === "drafts" && queue.outbox.value.some(x => x.draft && sameDraft(x.draft, m));
}
async function dropDraft(d: DraftKey | null) {
  if (d && cachedMessages.value.some(m => sameDraft(d, m))) {
    await invoke("mail_delete", { account: d.account, folder: d.folder, uids: [d.uid] }).catch(e => fail(i18n.value.mail.failed.delete, e));
  }
}
const notice = ref("");
let noticeTimer: ReturnType<typeof setTimeout>;
function status(text: string) {
  notice.value = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.value = ""; }, 4000);
}
const queue = createOutbox((o, key) => {
  const draft = cachedMessages.value.find(m => key && sameDraft(key, m)) ?? null;
  organizer.value = null;
  mailActive.value = true;
  recoverCompose({ ...blank(o.account), ...o, inReplyTo: o.in_reply_to, draft });
}, async draft => {
  await dropDraft(draft);
  await reload();
  status(i18n.value.mail.work.sent);
}, fail, () => !!compose.value, status);
async function send(letter: MailOutgoing, c: Compose, due?: number) {
  await queue.enqueue(letter, c.draft, due);
}
async function saveDraft(letter: MailOutgoing, c: Compose) {
  await invoke("mail_save_draft", { letter });
  await dropDraft(c.draft);
  await reload();
  status(i18n.value.mail.work.saved);
}
async function discardCompose(c: Compose) {
  await dropDraft(c.draft);
  if (compose.value?.id === c.id) compose.value = null;
  await reload();
}

const folderLabel = (f: MailFolder) => (f.role === "custom" ? f.name : i18n.value.mail.folders[f.role]);

export function useMail() {
  return {
    ...queue, recoverCompose, contact, related, tools, organizer, showTools, applyRules, openSmart, notice, status, attachment,
    matches, searching, searchError, clearSearch, checked, selectRow, checkedThreads, clearSelection, selectAll, moveSelection, clearing, lettersIn, requestClear, confirmClear, moveLetter,
    accounts, messages, mailActive, accountFilter, folder, smart, query, selectedKey, syncing, syncErrors, loadError, accountsReady, wizardOpen, showWizard, newMailbox, settingsAccount, prefs,
    myEmails, folderThreads, threads, selectedThread, inboxCount, folderCount, unreadTotal, hasFilters, knownPeople, compose, registerComposer, closeComposer,
    selectedAccounts, syncingSelection, syncSelection, syncAll,
    accountOf, isMine, laneColor, folderLabel, foldersFor, start, reload, sync, resetFilters, openAccount, selectMailSource, toggleAccount, toggleSmart, openFolder, openThread, openMessage,
    loadBody, setFlags, toggleStar, toggleUnread, archive, trash, moveThread, deleteForever, lastMove, undoMove, markAllRead,
    addAccount, savingDays, setDefaultDays, updateAccount, reconnectGoogle, setPassword, removeAccount, composeNew, reply, editDraft, send, saveDraft, discardCompose, fail,
  };
}
