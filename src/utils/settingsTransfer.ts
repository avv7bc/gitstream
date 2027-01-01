import type { AppSettings } from "@/composables/useSettings";
import type { MailAccount, MailAccountView, MailServer } from "@/types/mail";
import type { TreeNode } from "./sourceTree";
import { parseMailPreferences } from "./mailPreferences";

type Preferences = Record<string, string>;
export interface SettingsBackup {
  settings: AppSettings;
  accounts: MailAccount[];
  storage: Preferences;
}

const tree = "gitstream:repo-tree";
const tabs = "gitstream:repository-tabs";
const tools = "gitstream:mail-tools";
const prefs = "gitstream:mail-prefs";
const keys = new Set([
  tree, tabs, tools, prefs, "gitstream:repo-tree-next-id", "gitstream:last-repo-path",
  "gitstream:last-worktree-parent", "gitstream:last-clone-parent", "gitstream-fonts-skin-migrated",
  "gitstream-theme", "gitstream-skin", "gitstream-settings-geom", "gitstream-stats-geom-v2",
  "gitstream.fileStateFilters", "gitstream.treeExpanded", "gitstream.filesTreeWidth",
  ...["", "-focus", "-gitcomet", "-mail", "-staging"].map(s => "gitstream-layout" + s),
]);
const portable = (key: string) => keys.has(key) ||
  ["gitstream-skin-variant:", "gitstream:pull:", "gitstream:sql-dock:"].some(prefix => key.startsWith(prefix));

function read(store: Storage) {
  const values: Preferences = {};
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)!;
    if (portable(key)) values[key] = store.getItem(key)!;
  }
  return values;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid settings");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function checkServer(server: MailServer) {
  check(typeof server.host === "string" && server.host && Number.isInteger(server.port)
    && server.port > 0 && server.port <= 65535 && ["none", "tls", "starttls"].includes(server.security));
}

function visit(nodes: TreeNode[], fn: (node: TreeNode) => void) {
  check(Array.isArray(nodes));
  for (const n of nodes) {
    check(typeof n.id === "string" && n.id && typeof n.name === "string");
    if (n.type === "folder") visit(n.children, fn);
    else if (n.type === "sql") check(n.profile.id === n.id && ["postgres", "clickhouse", "sqlite"].includes(n.profile.engine));
    else if (n.type === "mail") check(typeof n.account === "string");
    else check(n.type === "repo" && typeof n.path === "string");
    fn(n);
  }
}

export function validateBackup(input: unknown): SettingsBackup {
  check(record(input) && record(input.settings) && record(input.storage) && Array.isArray(input.accounts));
  const { settings: s, storage, accounts } = input as unknown as SettingsBackup;
  check(["en", "ru"].includes(s.language) && [5, 10, 15, 20, 25, 30, 60].includes(s.network_timeout_secs)
    && [0, 1, 5, 15, 30, 60].includes(s.background_fetch_minutes)
    && Number.isInteger(s.editor_font_size) && s.editor_font_size >= 10 && s.editor_font_size <= 24
    && Number.isInteger(s.workbench_font_size) && s.workbench_font_size >= 11 && s.workbench_font_size <= 20
    && typeof s.editor_font_family === "string" && typeof s.workbench_font_family === "string"
    && [s.close_to_tray, s.files_tree_view, s.files_show_all].every(v => typeof v === "boolean"));
  check(new Set(accounts.map(a => a.id)).size === accounts.length);
  for (const a of accounts) {
    check(typeof a.id === "string" && a.id && typeof a.email === "string" && a.email && typeof a.name === "string");
    checkServer(a.imap);
    checkServer(a.smtp);
  }
  for (const [key, value] of Object.entries(storage)) {
    check(portable(key) && typeof value === "string");
    if (key === tree) visit(JSON.parse(value), () => {});
    else if ([tabs, tools, prefs].includes(key) || key.startsWith("gitstream-layout") ||
      key.startsWith("gitstream:pull:") || key.startsWith("gitstream:sql-dock:")) check(record(JSON.parse(value)));
  }
  return { settings: s, accounts, storage };
}

export function createBackup(settings: AppSettings, views: MailAccountView[], store: Storage) {
  const storage = read(store);
  const accounts = views.map(({ folders: _folders, synced_at: _sync, ...account }) => account);
  // Drafts and reminders belong to local work, even when stored next to preferences.
  if (storage[tabs]) {
    const { drafts: _drafts, ...workspace } = JSON.parse(storage[tabs]);
    storage[tabs] = JSON.stringify(workspace);
  }
  if (storage[tools]) {
    const { reminders: _reminders, ...config } = JSON.parse(storage[tools]);
    storage[tools] = JSON.stringify(config);
  }
  return validateBackup({ settings, accounts, storage });
}

export function prepareImport(backup: SettingsBackup, local: MailAccount[], store: Storage) {
  const storage = { ...backup.storage };
  const ids = new Map<string, string>();
  const accounts = backup.accounts.map(a => {
    const existing = local.find(b => b.email.toLowerCase() === a.email.toLowerCase() && b.imap.host === a.imap.host);
    // New mailboxes need fresh keychain IDs, even if a deleted account left credentials behind.
    const id = existing?.id ?? crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    ids.set(a.id, id);
    return { ...a, id };
  });
  const remap = (id: string) => ids.get(id) ?? id;
  if (storage[tree]) {
    const saved = new Map<string, string>();
    try {
      visit(JSON.parse(store.getItem(tree) ?? "[]"), n => {
        if (n.type === "sql" && n.profile.savedPassword) saved.set(n.id, JSON.stringify(n.profile));
      });
    } catch { saved.clear(); }
    const nodes = JSON.parse(storage[tree]);
    visit(nodes, n => {
      if (n.type === "mail") {
        n.account = remap(n.account);
        n.id = "mail-" + n.account;
      }
      if (n.type === "sql") n.profile.savedPassword = saved.get(n.id) === JSON.stringify(n.profile);
    });
    storage[tree] = JSON.stringify(nodes);
  }
  if (storage[prefs]) {
    const p = parseMailPreferences(storage[prefs]);
    for (const key of ["schedules", "intervals"] as const) {
      p[key] = Object.fromEntries(Object.entries(p[key]).map(([id, value]) => [remap(id), value]));
    }
    storage[prefs] = JSON.stringify(p);
  }
  const config = JSON.parse(storage[tools] ?? "{}");
  for (const rule of config.rules ?? []) rule.account = remap(rule.account);
  for (const folder of config.smart ?? []) {
    if (folder.accounts) folder.accounts = folder.accounts.map(remap);
    if (folder.folder?.account) folder.folder.account = remap(folder.folder.account);
  }
  config.reminders = JSON.parse(store.getItem(tools) ?? "{}").reminders ?? [];
  storage[tools] = JSON.stringify(config);
  const workspace = JSON.parse(storage[tabs] ?? "{}");
  workspace.drafts = JSON.parse(store.getItem(tabs) ?? "{}").drafts ?? {};
  storage[tabs] = JSON.stringify(workspace);
  return { settings: backup.settings, accounts, storage };
}

export async function applyImport(store: Storage, next: Preferences, commit: () => Promise<void>) {
  const previous = read(store);
  function replace(values: Preferences) {
    for (const key of Object.keys(read(store))) store.removeItem(key);
    for (const [key, value] of Object.entries(values)) store.setItem(key, value);
  }
  try {
    replace(next);
    await commit();
  } catch (error) {
    replace(previous);
    throw error;
  }
}
