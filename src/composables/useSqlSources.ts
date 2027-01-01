import { invoke } from "@tauri-apps/api/core";
import { ref, shallowRef } from "vue";
import type { TableMenuAction } from "@/utils/sqlStudio";
import type { SqlNode, SqlProfile } from "@/utils/sourceTree";

export type SqlSection = "columns" | "source" | "indexes" | "keys" | "triggers" | "properties" | "access" | "relations";

export type SqlOperation =
  | { kind: "probe"; createIfMissing?: boolean }
  | { kind: "objects"; offset: number; createIfMissing?: boolean }
  | { kind: "columns"; schema: string; table: string }
  | { kind: "details"; schema: string; table: string; objectKind: string; objectId?: number; section: Exclude<SqlSection, "columns"> | "arguments" }
  | { kind: "search"; term: string; offset: number }
  | { kind: "session"; tab: string; open: boolean; sql: string }
  | { kind: "export"; sql: string; marker: string; path: string; delimiter?:string; encoding?:string }
  | { kind: "backup"; path:string; restore:boolean; target?:string }
  | { kind: "migration"; table:string; definition:string; original:string; columns:string[] }
  | { kind: "query" | "read"; sql: string };

export interface SqlRows {
  columns: { name: string; dataType: string | null }[];
  rows: (string | null)[][];
  affected: number | null;
  truncated: boolean;
}

export interface SqlObject {
  schema: string;
  name: string;
  kind: string;
  id?: number;
  detail?: string;
}

export const canShareSsh = !globalThis.navigator?.userAgent.includes("Windows");
export const sqlEngineNames = { postgres: "PostgreSQL", clickhouse: "ClickHouse", sqlite: "SQLite" };

const activeSql = shallowRef<SqlNode | null>(null);
export type SqlNavigationAction =
  | { kind: "pick" | "preview" | "edit"; object: SqlObject }
  | { kind: "table"; action: TableMenuAction; object: SqlObject }
  | { kind: "create"; schema?: string };

const sqlNavigation = shallowRef<{ source: string; action: SqlNavigationAction }>();
const sqlTreeExpanded = ref(new Set<string>());
const sqlTreeFilter = ref("");
const sqlTreeSearch = ref(0);
const sqlSettings = shallowRef<{ node?: SqlNode; folder?: string } | null>(null);
const sqlRemoving = shallowRef<SqlNode | null>(null);
const sqlModalBusy = ref(false);
const passwords = new Map<string, string>();

export function useSqlSources() {
  return { activeSql, sqlSettings, sqlRemoving, sqlModalBusy, sqlNavigation, sqlTreeExpanded, sqlTreeFilter, sqlTreeSearch };
}

export function executeSql(
  profile: SqlProfile, operation: SqlOperation, requestId: string,
  { password, background, namespace }: { password?: string; background?: boolean; namespace?: string } = {},
) {
  return invoke<SqlRows>("sql_execute", { profile: { ...profile, namespace }, operation, requestId, background, password: password ?? passwords.get(profile.id) });
}

export function probeSsh(ssh: NonNullable<SqlProfile["ssh"]>, requestId: string) {
  return invoke<void>("sql_probe_ssh", { ssh, requestId });
}

export function cancelSql(requestId: string) {
  return invoke("sql_cancel", { requestId });
}

export function disconnectSql(id: string) {
  return invoke("sql_disconnect", { id });
}

export async function saveSqlPassword(profile: SqlProfile, password: string, remember: boolean) {
  if (remember) {
    const value = password || passwords.get(profile.id);
    if (value) await invoke("sql_store_password", { id: profile.id, password: value });
    passwords.delete(profile.id);
    return !!value || profile.savedPassword;
  }
  if (profile.savedPassword) await invoke("sql_store_password", { id: profile.id, password: null });
  if (password) passwords.set(profile.id, password);
  else if (profile.savedPassword) passwords.delete(profile.id);
  return false;
}

export async function removeSqlPassword(profile: SqlProfile) {
  await disconnectSql(profile.id);
  if (profile.savedPassword) await invoke("sql_store_password", { id: profile.id, password: null });
  passwords.delete(profile.id);
}
