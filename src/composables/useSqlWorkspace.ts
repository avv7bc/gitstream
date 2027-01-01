import { computed, reactive, watch } from "vue";
import type { SqlNode } from "@/utils/sourceTree";
import { useI18n } from "./useI18n";
import { showToast } from "./useToast";
import { cancelSql, canShareSsh, disconnectSql, executeSql, type SqlRows, type SqlObject } from "./useSqlSources";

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
  reconnectAttempt: number;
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
    connectRequest: null, columnRequest: null, connected: false, reconnectAttempt: 0,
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
  state.reconnectAttempt = 0;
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

const idleInterval = 15000;
const retryDelays = [1000, 2000, 4000];

export function monitorSqlConnection(state: SqlWorkspaceState, source: () => SqlNode) {
  const { i18n } = useI18n();
  const retrying = computed(() => state.reconnectAttempt > 0 && state.reconnectAttempt <= retryDelays.length);

  function failed(error: unknown) {
    const message = String(error);
    if (!source().profile.ssh || !message.startsWith("SSH: ")) return false;
    if (state.connected) {
      showToast({ kind: "warning", title: i18n.value.sql.sshLost, text: source().name });
      state.reconnectAttempt = 1;
    }
    state.connected = false;
    state.statusError = message;
    return true;
  }

  function restored() {
    if (state.reconnectAttempt) {
      showToast({ kind: "success", title: i18n.value.sql.sshRestored, text: source().name });
    }
    state.reconnectAttempt = 0;
    state.connected = true;
    state.statusError = "";
  }

  watch([
    () => source().profile,
    () => state.connected,
    () => state.reconnectAttempt,
    () => !!(state.connectRequest || state.columnRequest || state.tabs.some(tab => tab.pending)),
  ], ([profile, connected, attempt, busy], _, onCleanup) => {
    if (!profile.ssh || busy || (!connected && !retrying.value)) return;
    // A one-shot password login cannot be repeated without a prompt.
    if (!canShareSsh && profile.ssh.auth === "password") {
      if (attempt) state.reconnectAttempt = retryDelays.length + 1;
      return;
    }
    let stopped = false;
    let pending: string | null = null;
    let timer = setTimeout(check, connected ? idleInterval : retryDelays[attempt - 1]);

    function stop() {
      stopped = true;
      clearTimeout(timer);
      if (pending) void cancelSql(pending).catch(() => undefined);
      pending = null;
    }
    onCleanup(stop);

    function unavailable(error: unknown) {
      if (!failed(error) || /permission denied|host key verification failed/i.test(String(error))) {
        state.connected = false;
        state.statusError = String(error);
        state.reconnectAttempt = retryDelays.length + 1;
      } else if (attempt) {
        state.reconnectAttempt = attempt + 1;
      }
    }

    async function check() {
      timer = setTimeout(() => {
        stop();
        unavailable("SSH: " + i18n.value.sql.checkTimeout);
      }, 6000);
      try {
        if (attempt) await disconnectSql(profile.id);
        if (stopped) return;
        pending = crypto.randomUUID();
        await executeSql(profile, { kind: "probe" }, pending, { background: true });
        if (stopped) return;
        clearTimeout(timer);
        if (attempt) restored();
        else timer = setTimeout(check, idleInterval);
      } catch (error) {
        if (!stopped) unavailable(error);
      } finally {
        pending = null;
      }
    }
  }, { immediate: true });

  return { failed, restored, retrying };
}

export function writeSavedSql(id: string, entries: SavedSql[]) {
  localStorage.setItem(key(id), JSON.stringify(entries));
}

export function forgetSqlWorkspace(id: string) {
  resetSqlConnection(id);
  workspaces.delete(id);
  localStorage.removeItem(key(id));
}
