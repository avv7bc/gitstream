// Лента писем: сборка переписок, поиск, фильтры. Чистые функции без Vue и Tauri.
import type { MailMessage, MailRole } from "@/types/mail";

export interface MailThread {
  /** Ключ самого раннего письма — не меняется, пока приходят ответы. */
  key: string;
  account: string;
  /** От старых к новым, без дублей одного письма из разных папок. */
  messages: MailMessage[];
  /** Письма переписки, попавшие в открытую папку: по ним — дата, выдержка и действия. */
  scope: MailMessage[];
  last: MailMessage;
  unread: boolean;
  starred: boolean;
  attachments: boolean;
}

export type SmartFilter = "unread" | "starred" | "attachments" | "answer" | "waiting" | "people" | "bots";
export const SMART_FILTERS: SmartFilter[] = ["unread", "starred", "attachments", "answer", "waiting", "people", "bots"];

/** Письмо остаётся тем же после перемещения: номер (uid) меняется, Message-ID — нет. */
export function messageKey(m: MailMessage): string {
  return `${m.account}\n${m.message_id || `${m.folder}\n${m.uid}`}`;
}

export function subjectBase(s: string): string {
  let out = s.trim();
  for (;;) {
    const next = out.replace(/^(re|fwd?|aw|wg|отв|ha|на)\s*(\[\d+\])?\s*:\s*/i, "");
    if (next === out) return out;
    out = next;
  }
}

/** Порядок предпочтения, когда одно письмо лежит в нескольких папках (Gmail, письмо себе). */
const ROLE_ORDER: MailRole[] = ["inbox", "drafts", "sent", "custom", "archive", "spam", "trash"];

export function buildThreads(messages: MailMessage[], inScope: (m: MailMessage) => boolean, threaded = true): MailThread[] {
  // Переписка собирается по Message-ID / References; одинаковая тема её не склеивает.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) !== undefined && parent.get(x) !== r) {
      const n = parent.get(x)!;
      parent.set(x, r);
      x = n;
    }
    return r;
  };
  for (const m of messages) {
    const key = messageKey(m);
    if (!parent.has(key)) parent.set(key, key);
    if (!threaded) continue;
    for (const ref of m.references) {
      const k = `${m.account}\n${ref}`;
      if (!parent.has(k)) parent.set(k, k);
      parent.set(find(k), find(key));
    }
  }

  const groups = new Map<string, MailMessage[]>();
  for (const m of messages) {
    const root = find(messageKey(m));
    const g = groups.get(root);
    if (g) g.push(m);
    else groups.set(root, [m]);
  }

  const out: MailThread[] = [];
  for (const all of groups.values()) {
    const scope = all.filter(inScope).sort((a, b) => a.date - b.date);
    if (!scope.length) continue;
    // Удалённое и спам показываем только в их собственных папках.
    const hidden = new Set<MailRole>(["trash", "spam"]);
    const seen = new Map<string, MailMessage>();
    for (const m of all) {
      if (hidden.has(m.role) && !scope.includes(m)) continue;
      const k = messageKey(m);
      const old = seen.get(k);
      const better = !old || (!scope.includes(old) && (scope.includes(m) || ROLE_ORDER.indexOf(m.role) < ROLE_ORDER.indexOf(old.role)));
      if (better) seen.set(k, m);
    }
    const list = [...seen.values()].sort((a, b) => a.date - b.date || a.uid - b.uid);
    out.push({
      key: messageKey(list[0]),
      account: list[0].account,
      messages: list,
      scope,
      last: scope[scope.length - 1],
      unread: scope.some((m) => m.unread),
      starred: list.some((m) => m.starred),
      attachments: list.some((m) => m.attachments),
    });
  }
  return out.sort((a, b) => b.last.date - a.last.date);
}

/** Слова запроса плюс from: to: subject: is:unread|starred has:attachment */
export function matchQuery(m: MailMessage, query: string, hits?: Set<string>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((w) => {
    const i = w.indexOf(":");
    const key = i > 0 ? w.slice(0, i) : "";
    const value = w.slice(i + 1);
    const people = (l: MailMessage["to"]) => l.some((p) => `${p.name} ${p.email}`.toLowerCase().includes(value));
    switch (key) {
      case "filename": return !!value && !!hits?.has(w);
      case "after":
      case "before": {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const day = Date.parse(value + "T00:00:00") / 1000;
        return key === "after" ? m.date >= day : m.date < day;
      }
      case "from": return people([m.from]);
      case "to": return people([...m.to, ...m.cc]);
      case "subject": return m.subject.toLowerCase().includes(value);
      case "is": return value === "unread" ? m.unread : value === "starred" ? m.starred : false;
      case "has": return value.startsWith("att") && m.attachments;
    }
    return hits?.has(w) || `${m.subject} ${m.snippet} ${m.from.name} ${m.from.email}`.toLowerCase().includes(w);
  });
}

export function matchSmart(t: MailThread, f: SmartFilter, myEmails: Set<string>): boolean {
  switch (f) {
    case "unread": return t.unread;
    case "starred": return t.starred;
    case "attachments": return t.attachments;
    case "people": return !t.last.automated;
    case "bots": return t.last.automated;
    case "answer":
    case "waiting": {
      const last = [...t.messages].reverse().find(m => m.role !== "drafts");
      return !!last && !last.automated && myEmails.has(last.from.email.toLowerCase()) === (f === "waiting");
    }
  }
}

export type DateGroup = "today" | "yesterday" | "week" | "month" | "earlier";
export function dateGroup(ts: number, now = new Date()): DateGroup {
  const d = new Date(ts * 1000);
  const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / 86_400_000;
  const diff = day(now) - day(d);
  if (diff <= 0) return "today";
  if (diff === 1) return "yesterday";
  if (diff < 7) return "week";
  return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear() ? "month" : "earlier";
}

/** В списке: время сегодня, иначе дата; год — только если он не текущий. */
export function shortDate(ts: number, locale: string, now = new Date()): string {
  const d = new Date(ts * 1000);
  if (dateGroup(ts, now) === "today") return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString(locale, d.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { day: "2-digit", month: "2-digit", year: "2-digit" });
}

/** Отделяет цитату в конце текстового письма: её показываем свёрнутой. */
export function splitQuote(text: string): { body: string; quote: string } {
  const lines = text.replace(/\s+$/, "").split("\n");
  let i = lines.length;
  while (i > 0 && (lines[i - 1].startsWith(">") || !lines[i - 1].trim())) i--;
  if (!lines.slice(i).some((l) => l.startsWith(">"))) return { body: lines.join("\n"), quote: "" };
  // Строка «…, Иван писал:» относится к цитате.
  if (i > 0 && /:\s*$/.test(lines[i - 1]) && /\d/.test(lines[i - 1])) i--;
  return { body: lines.slice(0, i).join("\n").trimEnd(), quote: lines.slice(i).join("\n").trim() };
}

export function validEmail(s: string): boolean {
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(s);
}

/** «Имя <адрес>», «адрес» или список через запятую. */
export function parsePeople(text: string): { name: string; email: string }[] {
  return text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^"?([^"<]*?)"?\s*<([^>]+)>$/.exec(s);
    return m ? { name: m[1].trim(), email: m[2].trim() } : { name: "", email: s };
  });
}

/** Кому отвечать. На своё письмо — его получателям, а не себе. */
export function replyRecipients(m: MailMessage, all: boolean, myEmails: Set<string>) {
  const mine = (p: { email: string }) => myEmails.has(p.email.toLowerCase());
  const to = mine(m.from) ? m.to.slice() : [m.from];
  if (!all) return { to, cc: [] };
  const taken = new Set(to.map((p) => p.email.toLowerCase()));
  const cc = [...m.to, ...m.cc].filter((p) => {
    const e = p.email.toLowerCase();
    if (mine(p) || taken.has(e)) return false;
    taken.add(e);
    return true;
  });
  return { to, cc };
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
