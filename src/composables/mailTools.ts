import { ref, watch } from "vue";
import type { MailMessage, MailRole } from "@/types/mail";
import type { SmartFilter } from "@/utils/mailThreads";
import { useI18n } from "./useI18n";
import { invoke } from "./useProgress";
import { inTray } from "./tray";
import { showMailToast } from "./useToast";

export type MailLocation = Exclude<MailRole, "custom"> | { account: string; path: string };
export interface SmartFolder {
  id: string;
  name: string;
  folder: MailLocation;
  accounts: string[] | null;
  filters: SmartFilter[];
  query: string;
}
export interface MailRule {
  id: string;
  name: string;
  account: string;
  from: string;
  subject: string;
  action: "star" | "read" | "archive" | `folder:${string}`;
  enabled: boolean;
}
interface MailTools {
  smart: SmartFolder[];
  rules: MailRule[];
  templates: { name: string; text: string; subject: string }[];
  reminders: { key: string; account: string; due: number; subject: string; notified: boolean; ifUnanswered?: boolean; snooze?: boolean }[];
}

export function matchesRule(r: MailRule, m: MailMessage) {
  return r.account === m.account && m.role === "inbox" && !!(r.from || r.subject)
    && (!r.from || r.from.toLowerCase() === m.from.email.toLowerCase())
    && m.subject.toLowerCase().includes(r.subject.toLowerCase());
}

const storage = "gitstream:mail-tools";
function read(): MailTools {
  const data: MailTools = { smart: [], rules: [], templates: [], reminders: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(storage) ?? "{}");
    for (const k of Object.keys(data) as (keyof MailTools)[]) {
      if (Array.isArray(saved[k])) data[k] = saved[k];
    }
  } catch { /* Storage unavailable */ }
  return data;
}
export const tools = ref(read());
const { i18n } = useI18n();
watch(tools, v => {
  try { localStorage.setItem(storage, JSON.stringify(v)); }
  catch { showMailToast({ title: i18n.value.mail.work.storage, kind: "error" }); }
}, { deep: true });
export type ToolTab = "smart" | "rules" | "reminders" | "outbox";
export const organizer = ref<ToolTab | null>(null);
export const reminderTarget = ref<MailMessage | null>(null);
export function showTools(tab: ToolTab, target?: MailMessage) {
  reminderTarget.value = target ?? null;
  organizer.value = tab;
}
export function localDate(ms: number) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function resolveReplies(incoming: MailMessage[]) {
  if (!tools.value.reminders.some(r => r.ifUnanswered)) return;
  const answered = new Set(incoming.filter(m => !m.automated && m.role === "inbox")
    .flatMap(m => m.references.map(id => m.account + "\n" + id)));
  tools.value.reminders = tools.value.reminders.filter(r => !r.ifUnanswered || !answered.has(r.key));
}
export function checkReminders(now: number) {
  const due = tools.value.reminders.filter(r => !r.notified && r.due <= now);
  if (!due.length) return;
  for (const r of due) r.notified = true;
  const t = i18n.value.mail;
  if (inTray.value) {
    // Тема письма не должна попадать на экран блокировки.
    void invoke("mail_notify", { body: `${t.work.reminders} (${due.length})` }).catch(() => {});
  }
  showMailToast({ title: t.work.reminders, text: due.length === 1 ? due[0].subject : String(due.length),
    action: { label: t.open, run: () => showTools("reminders") }, timeout: 12000 });
}
