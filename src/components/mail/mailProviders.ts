import type { MailServer } from "@/types/mail";

export interface MailProvider {
  id: string;
  name: string;
  glyph: string;
  color: string;
  domains: string[];
  imap: MailServer;
  smtp: MailServer;
  /** Нужен отдельный пароль приложения; страница, где его создают. */
  appPassword?: string;
  /** IMAP у провайдера по умолчанию выключен. */
  enableImap?: boolean;
}
const tls = (host: string, port: number): MailServer => ({ host, port, security: "tls" });
const starttls = (host: string, port: number): MailServer => ({ host, port, security: "starttls" });

export const PROVIDERS: MailProvider[] = [
  { id: "gmail", name: "Gmail", glyph: "G", color: "#d93f33", domains: ["gmail.com", "googlemail.com"], imap: tls("imap.gmail.com", 993), smtp: tls("smtp.gmail.com", 465), appPassword: "https://myaccount.google.com/apppasswords" },
  { id: "icloud", name: "iCloud Mail", glyph: "iC", color: "#6d7688", domains: ["icloud.com", "me.com", "mac.com"], imap: tls("imap.mail.me.com", 993), smtp: starttls("smtp.mail.me.com", 587), appPassword: "https://account.apple.com/account/manage" },
  { id: "yandex", name: "Яндекс Почта", glyph: "Я", color: "#e8391b", domains: ["yandex.ru", "ya.ru", "yandex.com", "yandex.by", "yandex.kz"], imap: tls("imap.yandex.ru", 993), smtp: tls("smtp.yandex.ru", 465), appPassword: "https://id.yandex.ru/security/app-passwords", enableImap: true },
  { id: "mailru", name: "Mail.ru", glyph: "@", color: "#005ff9", domains: ["mail.ru", "bk.ru", "inbox.ru", "list.ru", "internet.ru"], imap: tls("imap.mail.ru", 993), smtp: tls("smtp.mail.ru", 465), appPassword: "https://account.mail.ru/user/2-step-auth/passwords" },
  { id: "fastmail", name: "Fastmail", glyph: "F", color: "#3b5bdb", domains: ["fastmail.com", "fastmail.fm"], imap: tls("imap.fastmail.com", 993), smtp: tls("smtp.fastmail.com", 465), appPassword: "https://app.fastmail.com/settings/security" },
  { id: "imap", name: "", glyph: "", color: "#16808a", domains: [], imap: tls("", 993), smtp: starttls("", 587) },
];
const OUTLOOK = /^(outlook|hotmail|live|msn)\./;
export const isOutlook = (email: string) => OUTLOOK.test(email.split("@")[1]?.toLowerCase() ?? "");
export const providerFor = (email: string) => PROVIDERS.find((p) => p.domains.includes(email.split("@")[1]?.toLowerCase() ?? ""));
export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1];
