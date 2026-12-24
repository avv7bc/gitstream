// Типы почты — как в JSON из src-tauri/src/mail/types.rs.
export type MailSecurity = "tls" | "starttls" | "none";
export interface MailServer { host: string; port: number; security: MailSecurity }

export interface MailAccount {
  id: string;
  name: string;
  email: string;
  login: string;
  sender: string;
  provider: string;
  auth?: "password" | "google";
  /** Номер lane-цвета скина, 1..6. */
  color: number;
  imap: MailServer;
  smtp: MailServer;
  days: number;
  inherit_days?: boolean | null;
  notify: boolean;
  signature: string;
}

export type MailRole = "inbox" | "sent" | "drafts" | "archive" | "spam" | "trash" | "custom";
export interface MailFolder { path: string; name: string; role: MailRole }
export interface MailAccountView extends MailAccount { folders: MailFolder[]; synced_at: number | null }

export interface MailPerson { name: string; email: string }

export interface MailGitRef {
  slug: string;
  host: string;
  pr: number | null;
  issue: number | null;
  sha: string | null;
  tag: string | null;
  url: string | null;
}

export interface MailMessage {
  account: string;
  folder: string;
  role: MailRole;
  uid: number;
  message_id: string;
  references: string[];
  subject: string;
  from: MailPerson;
  to: MailPerson[];
  cc: MailPerson[];
  /** unix-секунды */
  date: number;
  unread: boolean;
  starred: boolean;
  snippet: string;
  attachments: boolean;
  automated: boolean;
  git: MailGitRef | null;
}

export interface MailAttachment { index: number; name: string; size: number; patch: boolean }

export interface MailBody {
  bcc?: MailPerson[];
  html: string | null;
  text: string;
  styled: boolean;
  blocked_images: number;
  attachments: MailAttachment[];
  inline_patch: boolean;
}

export interface MailOutgoing {
  attached: AttachedFile[];
  account: string;
  to: MailPerson[];
  cc: MailPerson[];
  bcc: MailPerson[];
  subject: string;
  text: string;
  html: string;
  in_reply_to: string | null;
  references: string[];
  files: string[];
}

export interface MailError { kind: string; message: string }

export interface AttachedFile { name: string; data: string }
export type DraftKey = Pick<MailMessage, "account" | "folder" | "uid" | "message_id">;
export interface PendingSend {
  id: number;
  account: string;
  due: number;
  subject: string;
  status: "waiting" | "paused" | "sending" | "failed";
  draft: DraftKey | null;
}
