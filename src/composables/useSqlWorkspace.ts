import { reactive } from "vue";
import { cancelSql, type SqlRows, type SqlObject } from "./useSqlSources";

export interface SqlTab {
  id: string;
  name: string;
  sql: string;
  result: SqlRows | null;
  error: string;
  pending: string | null;
}

export interface SavedSql {
  name: string;
  sql: string;
}

export interface SqlWorkspaceState {
  tabs: SqlTab[];
  current: string;
  objects: SqlObject[];
  selected: SqlObject | null;
  columns: SqlRows | null;
  connectRequest: string | null;
  columnRequest: string | null;
  connected: boolean;
  statusError: string;
  structureError: string;
  saved: SavedSql[];
  history: SavedSql[];
}

const workspaces = new Map<string, SqlWorkspaceState>();
const key = (id: string) => "gitstream:sql-queries:" + id;

export function makeSqlTab(name: string, sql = "SELECT 1;"): SqlTab {
  return { id: crypto.randomUUID(), name, sql, result: null, error: "", pending: null };
}

export function sqlWorkspace(id: string, title: string): SqlWorkspaceState {
  const prior = workspaces.get(id);
  if (prior) return prior;
  let saved: SavedSql[] = [];
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key(id)) ?? "[]");
    if (Array.isArray(stored)) saved = stored.filter(entry => typeof entry?.name === "string" && typeof entry?.sql === "string");
  } catch { /* an old or invalid local value can be replaced */ }
  const tab = makeSqlTab(title);
  const state = reactive<SqlWorkspaceState>({
    tabs: [tab], current: tab.id, objects: [], selected: null, columns: null,
    connectRequest: null, columnRequest: null, connected: false,
    statusError: "", structureError: "", saved, history: [],
  });
  workspaces.set(id, state);
  return state;
}

export function cancelSqlWorkspace(state: SqlWorkspaceState) {
  for (const id of [state.connectRequest, state.columnRequest, ...state.tabs.map(tab => tab.pending)]) {
    if (id) void cancelSql(id).catch(() => undefined);
  }
  state.connectRequest = state.columnRequest = null;
  state.tabs.forEach(tab => { tab.pending = null; });
}

export function writeSavedSql(id: string, entries: SavedSql[]) {
  localStorage.setItem(key(id), JSON.stringify(entries));
}

export function forgetSqlWorkspace(id: string) {
  const state = workspaces.get(id);
  if (state) cancelSqlWorkspace(state);
  workspaces.delete(id);
  localStorage.removeItem(key(id));
}
