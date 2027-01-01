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
  moreObjects: boolean;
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
    tabs: [tab], current: tab.id, objects: [], moreObjects: false, selected: null, columns: null,
    connectRequest: null, columnRequest: null, connected: false,
    statusError: "", structureError: "", saved, history: [],
  });
  workspaces.set(id, state);
  return state;
}

export function resetSqlConnection(id: string) {
  const state = workspaces.get(id);
  if (!state) return;
  for (const request of [state.connectRequest, state.columnRequest, ...state.tabs.map(tab => tab.pending)]) {
    if (request) void cancelSql(request).catch(() => undefined);
  }
  state.connectRequest = state.columnRequest = null;
  state.connected = false;
  state.objects = [];
  state.moreObjects = false;
  state.selected = null;
  state.columns = null;
  state.statusError = state.structureError = "";
  for (const tab of state.tabs) {
    tab.pending = null;
    tab.result = null;
    tab.error = "";
  }
}

export function writeSavedSql(id: string, entries: SavedSql[]) {
  localStorage.setItem(key(id), JSON.stringify(entries));
}

export function forgetSqlWorkspace(id: string) {
  resetSqlConnection(id);
  workspaces.delete(id);
  localStorage.removeItem(key(id));
}
