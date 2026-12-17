import { computed, reactive, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "./useI18n";
import { showToast } from "./useToast";

export interface MailNode {
  type: "email";
  id: string;
  name: string;
  address: string;
}

export type Filter = "all" | "unseen" | "starred";
export type Role = "inbox" | "archive" | "all" | "trash" | "spam" | "sent" | "drafts" | "folder";
export interface Folder {
  id: string;
  name: string;
  role: Role;
}
export interface Header {
  uid: number;
  sender: string;
  email: string;
  date: number | null;
  subject: string;
  preview: string;
  seen: boolean;
  starred: boolean;
}
interface Content {
  text: string;
  html: string | null;
  to: string;
  files: { name: string; size: number }[];
}
export interface Page {
  messages: Header[];
  folders: Folder[];
  validity: number;
  total: number;
  more: boolean;
  unread: number;
  next: number | null;
}

function newState(id: string) {
  return {
    id,
    visited: false,
    folders: [] as Folder[],
    pinned: null as Header | null,
    folder: "INBOX",
    filter: "all" as Filter,
    page: 0,
    data: null as Page | null,
    uid: null as number | null,
    content: null as Content | null,
    loading: false,
    reading: false,
    error: "",
    readError: "",
    query: "",
    search: "",
    reverse: false,
    updating: false,
    listTop: 0,
    bodyTop: 0,
    opened: false,
    lastSync: 0,
    generation: 0,
    readSeq: 0,
    unread: 0,
    next: null as number | null,
    address: "",
  };
}
export type MailState = ReturnType<typeof newState>;
export const accounts = reactive(new Map<string, MailState>());
export const activeMail = ref<string | null>(null);
export const mailbox = computed(() => (activeMail.value ? accounts.get(activeMail.value) : undefined));
export const mailDialog = ref(false);
export const compactMail = ref(localStorage.getItem("gitstream:compact-mail") === "1");
const { i18n } = useI18n();
export const mailLabels = computed(() => i18n.value.mail);
export function mailError(error: unknown) {
  const errors = mailLabels.value.errors;
  return Object.hasOwnProperty.call(errors, String(error))
    ? errors[String(error) as keyof typeof errors]
    : errors.internal;
}

export function registerAccount(node: MailNode) {
  if (accounts.has(node.id)) return;
  accounts.set(node.id, { ...newState(node.id), address: node.address });
  void refreshMailbox(accounts.get(node.id)!, true);
}

function request<T>(s: MailState, type: string, args: object = {}) {
  return invoke<T>("mail_request", { id: s.id, request: { type, ...args } });
}
export async function removeAccount(node: MailNode) {
  const state = accounts.get(node.id);
  if (!state) return;
  await request(state, "remove");
  state.generation++;
  state.readSeq++;
  accounts.delete(node.id);
  if (activeMail.value === node.id) activeMail.value = null;
}

export function visibleMessages(s: MailState) {
  const q = s.query.trim() === s.search ? "" : s.query.toLocaleLowerCase().trim();
  const result = (s.data?.messages ?? []).filter(
    (m) => !q || [m.subject, m.sender, m.email, m.preview].some((str) => str.toLocaleLowerCase().includes(q)),
  );
  return s.reverse ? result.reverse() : result;
}

export function currentHeader(s: MailState) {
  return s.data?.messages.find((m) => m.uid === s.uid) ?? s.pinned;
}

function resetSelection(s: MailState) {
  s.readSeq++;
  s.uid = null;
  s.pinned = null;
  s.content = null;
  s.readError = "";
  s.bodyTop = 0;
  s.reading = false;
  s.opened = false;
}

export function goFolder(s: MailState, folder: string, filter: Filter = "all", page = 0, search = "") {
  if (s.updating) return;
  s.folder = folder;
  s.filter = filter;
  s.page = page;
  s.query = s.search = search;
  s.data = null;
  s.listTop = 0;
  resetSelection(s);
  void refreshMailbox(s, true);
}

function apply(s: MailState, data: Page, cached: boolean) {
  const previous = s.data?.validity;
  s.data = data;
  s.folders = data.folders;
  if (s.pinned && data.messages.some((m) => m.uid === s.uid)) s.pinned = null;
  if (!cached || !s.lastSync) s.unread = data.unread;
  if (!cached) {
    if (s.next && data.next && data.next > s.next && data.unread > 0) {
      showToast({ title: mailLabels.value.newMail });
    }
    s.next = data.next;
    s.lastSync = Date.now();
  }
  if (previous !== data.validity || !currentHeader(s)) resetSelection(s);
  // PEEK previews never silently mark the first unread message as read.
  if (!s.uid && s.query === s.search && s.id === activeMail.value) previewFirst(s);
  else if (!cached && s.readError && !s.reading && s.id === activeMail.value) {
    const m = currentHeader(s);
    if (m) void openMessage(s, m, false);
  }
}

export async function refreshMailbox(s: MailState, restore = false) {
  if (s.updating || (s.loading && !restore)) return;
  const generation = ++s.generation;
  const params = { folder: s.folder, filter: s.filter, page: s.page };
  s.loading = true;
  s.error = "";
  try {
    if (restore && !s.search) {
      const cached = await request<Page | null>(s, "cached", params);
      if (s.generation !== generation) return;
      if (cached) apply(s, cached, true);
    }
    const result = await request<Page>(s, "sync", { ...params, search: s.search });
    if (s.generation === generation) apply(s, result, false);
  } catch (e) {
    if (s.generation === generation) s.error = mailError(e);
  } finally {
    if (s.generation === generation) s.loading = false;
  }
}

export function startMailSync() {
  const timer = setInterval(() => {
    for (const state of accounts.values()) void refreshMailbox(state);
  }, 120_000);
  return () => clearInterval(timer);
}

export function searchPage(s: MailState, value: string) {
  if (!value && s.search) {
    goFolder(s, s.folder, s.filter);
    return;
  }
  s.query = value;
  if (!visibleMessages(s).some((m) => m.uid === s.uid)) {
    resetSelection(s);
  }
}

export function previewFirst(s: MailState) {
  const first = visibleMessages(s)[0];
  if (first && !s.uid) void openMessage(s, first, false);
}
export function selectAccount(id: string) {
  const s = accounts.get(id);
  if (!s) return;
  s.visited = true;
  activeMail.value = id;
  previewFirst(s);
}

function messageId(s: MailState, uid: number) {
  return { folder: s.folder, validity: s.data!.validity, uid };
}

export async function openMessage(s: MailState, header: Header, explicit = true) {
  if ((explicit && s.updating) || !s.data) return;
  if (explicit) s.opened = true;
  const message = messageId(s, header.uid);
  if (s.uid !== header.uid || !s.content) {
    const seq = ++s.readSeq;
    s.pinned = null;
    s.uid = header.uid;
    s.bodyTop = 0;
    s.readError = "";
    s.content = null;
    s.reading = true;
    try {
      const content = await request<Content>(s, "body", { message });
      if (s.readSeq !== seq) return;
      s.content = content;
    } catch (e) {
      if (s.readSeq === seq) s.readError = mailError(e);
      return;
    } finally {
      if (s.readSeq === seq) s.reading = false;
    }
  }
  if (explicit && !header.seen && activeMail.value === s.id && !s.loading && !s.error) {
    await markSeen(s, [header.uid], true);
  }
}

async function change(s: MailState, type: string, args: object, success: () => void) {
  if (!s.data || s.updating || s.loading) return;
  s.updating = true;
  try {
    await request(s, type, args);
    success();
  } catch (e) {
    showToast({ title: mailError(e), kind: "error" });
  } finally {
    s.updating = false;
  }
}

export function markSeen(s: MailState, uids: number[], value: boolean) {
  if (!uids.length) return;
  return change(s, "seen", { folder: s.folder, validity: s.data!.validity, uids, value }, () => {
    for (const m of s.pinned ? [...s.data!.messages, s.pinned] : s.data!.messages) {
      if (!uids.includes(m.uid) || m.seen === value) continue;
      m.seen = value;
      if (s.folder === "INBOX") s.unread = Math.max(0, s.unread + (value ? -1 : 1));
    }
    if (s.filter === "unseen" && value) prune(s, uids);
    if (!value && s.filter === "unseen" && s.pinned && uids.includes(s.pinned.uid)) restorePinned(s);
  });
}

function restorePinned(s: MailState) {
  if (!s.pinned) return;
  s.data!.messages.push(s.pinned);
  s.data!.messages.sort((a, b) => b.uid - a.uid);
  s.data!.total++;
  s.pinned = null;
}

function prune(s: MailState, uids: number[]) {
  // Keep the opened message readable when it drops out of a virtual folder.
  if (s.uid && uids.includes(s.uid)) s.pinned = currentHeader(s) ?? null;
  s.data!.messages = s.data!.messages.filter((m) => !uids.includes(m.uid));
  s.data!.total = Math.max(0, s.data!.total - uids.length);
}

export function toggleStar(s: MailState, m: Header) {
  const value = !m.starred;
  return change(s, "star", { message: messageId(s, m.uid), value }, () => {
    m.starred = value;
    if (s.filter === "starred" && !value) prune(s, [m.uid]);
    if (s.filter === "starred" && value && s.pinned?.uid === m.uid) restorePinned(s);
  });
}

export function moveMessage(s: MailState, destination: string) {
  const m = currentHeader(s);
  if (!m || !destination || destination === s.folder) return;
  return change(s, "move", { message: messageId(s, m.uid), destination }, () => {
    if (s.folder === "INBOX" && !m.seen) s.unread = Math.max(0, s.unread - 1);
    if (!s.pinned) prune(s, [m.uid]);
    resetSelection(s);
    previewFirst(s);
  });
}

export async function saveAttachment(s: MailState, index: number) {
  if (!s.uid || !s.content) return;
  try {
    await request(s, "save", { message: messageId(s, s.uid), index });
  } catch (e) {
    showToast({ title: mailError(e), kind: "error" });
  }
}
