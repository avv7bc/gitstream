import { describe, expect, it } from "vitest";
import { decryptSettings, encryptSettings } from "./settingsArchive";
import { applyImport, createBackup, prepareImport, validateBackup } from "./settingsTransfer";
import type { MailAccountView } from "@/types/mail";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    key: i => [...values.keys()][i] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
  };
}

const settings = {
  network_timeout_secs: 15, background_fetch_minutes: 5, close_to_tray: true,
  workbench_font_family: "Ubuntu", workbench_font_size: 15, editor_font_family: "", editor_font_size: 14,
  language: "ru", files_tree_view: true, files_show_all: false,
};
const account: MailAccountView = {
  name: "Почта", id: "0123456789ab", email: "work@example.org", login: "", sender: "", color: 3,
  provider: "imap", imap: { host: "imap.example.org", port: 993, security: "tls" },
  smtp: { host: "smtp.example.org", port: 465, security: "tls" }, days: 90, notify: true,
  signature: "Подпись", synced_at: 123, folders: [],
};
const backup = createBackup(settings, [account], memoryStorage({
  "gitstream-theme": "github",
  "gitstream:repo-tree": JSON.stringify([{ type: "folder", id: "f1", name: "Work", children: [
    { type: "mail", id: "mail-" + account.id, name: "Почта", account: account.id },
    { type: "sql", id: "db", name: "Main", profile: { id: "db", engine: "postgres", savedPassword: true } },
  ] }]),
  "gitstream:mail-prefs": JSON.stringify({ schedules: { [account.id]: { minutes: 5 } } }),
  "gitstream:mail-tools": JSON.stringify({ rules: [{ account: account.id }], reminders: [{ key: "local" }] }),
  "gitstream:repository-tabs": JSON.stringify({ drafts: { repo: "draft" }, tabs: [] }),
  "gitstream:sql-dock:db": "{}", "gitstream:sql-queries:db": "private", unrelated: "token",
}));

describe("settings transfer", () => {
  const password = " Пароль 🔒 123 ";
  it("uses fresh randomness and round-trips UTF-8 without embedding cleartext", async () => {
    const file = await encryptSettings(backup, password);
    expect(file).not.toEqual(await encryptSettings(backup, password));
    const raw = new TextDecoder().decode(file);
    expect(raw).not.toContain(account.email);
    expect(raw).not.toContain(password);
    expect(validateBackup(await decryptSettings(file, password))).toEqual(backup);
  });
  it("rejects incorrect passwords, changes to ciphertext and unknown versions", async () => {
    const file = await encryptSettings(backup, password);
    await expect(decryptSettings(file, password.trim())).rejects.toThrow();
    file[file.length - 1] ^= 1;
    await expect(decryptSettings(file, password)).rejects.toThrow();
    file[9] = 9;
    await expect(decryptSettings(file, password)).rejects.toThrow();
    await expect(decryptSettings(file.slice(0, 10), password)).rejects.toThrow();
  });
  it("excludes cache, unrelated storage, drafts and local reminders", () => {
    expect(backup.accounts[0]).not.toHaveProperty("synced_at");
    expect(backup.accounts[0]).not.toHaveProperty("folders");
    expect(backup.storage["gitstream:sql-dock:db"]).toBe("{}");
    expect(JSON.stringify(backup.storage)).not.toMatch(/unrelated|draft|reminders|private/);
  });
  it("relinks mail settings and never imports a keychain reference", () => {
    const { accounts, storage } = prepareImport(backup, [], memoryStorage());
    const id = accounts[0].id;
    const [mail, sql] = JSON.parse(storage["gitstream:repo-tree"])[0].children;
    expect(id).not.toBe(account.id);
    expect(mail.account).toBe(id);
    expect(sql.profile.savedPassword).toBe(false);
    expect(JSON.parse(storage["gitstream:mail-prefs"]).schedules[id].minutes).toBe(5);
    expect(JSON.parse(storage["gitstream:mail-tools"]).rules[0].account).toBe(id);
    expect(prepareImport(backup, [account], memoryStorage()).accounts[0].id).toBe(account.id);
  });
  it("rejects invalid settings and unknown storage keys before applying", () => {
    expect(() => validateBackup({ ...backup, settings: { ...settings, language: "bad" } })).toThrow();
    expect(() => validateBackup({ ...backup, storage: { unrelated: "x" } })).toThrow();
    expect(() => validateBackup({ ...backup, storage: { "gitstream:repo-tree": "[{}]" } })).toThrow();
  });
  it("preserves unrelated keys and restores previous settings on either write failure", async () => {
    const store = memoryStorage({ "gitstream-theme": "dark", unrelated: "keep" });
    await expect(applyImport(store, backup.storage, async () => { throw Error("disk"); })).rejects.toThrow();
    expect(store.getItem("gitstream-theme")).toBe("dark");
    expect(store.length).toBe(2);
    const set = store.setItem;
    store.setItem = (key, value) => {
      if (key === "gitstream:mail-prefs") throw Error("quota");
      set(key, value);
    };
    await expect(applyImport(store, backup.storage, async () => {})).rejects.toThrow("quota");
    expect(store.getItem("gitstream-theme")).toBe("dark");
    expect(store.getItem("unrelated")).toBe("keep");
    expect(store.length).toBe(2);
  });
});
