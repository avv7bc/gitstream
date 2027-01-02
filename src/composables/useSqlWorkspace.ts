import { computed, reactive, shallowReactive, watch } from "vue";
import type { ResultColumns } from "@/utils/sqlRows";
import type { SqlNode } from "@/utils/sourceTree";
import { moveNavigatorToSources, restoreDock, type Dock } from "@/utils/sqlDock";
import { objectKey } from "@/utils/sqlStudio";
import { useI18n } from "./useI18n";
import { forgetSqlLog, useSqlLog } from "./useSqlLog";
import { cancelSql, canShareSsh, disconnectSql, executeSql, type SqlRows, type SqlObject, type SqlSection } from "./useSqlSources";

export interface SqlTab {
  id: string;
  name: string;
  sql: string;
  result: SqlRows | null;
  preview?: SqlObject;
  tableSection?: "data" | "structure" | "ddl";
  namespace?: string;
  draft?: import("@/utils/sqlData").GridDraft;
  page?: import("@/utils/sqlPage").Page;
  session?: string;
  manual?: boolean;
  transaction?: boolean;
  keepGoing?: boolean;
  executed?: string;
  errorOffset?: number;
  results?: { sql: string; result: SqlRows | null; elapsed?: number }[];
  elapsed?: number;
  resultColumns?: ResultColumns;
  pending: string | null;
}

export interface SqlHistoryEntry {
  name: string;
  sql: string;
}

export interface SqlWorkspaceState {
  dock: Dock;
  tabs: SqlTab[];
  current: string;
  objects: SqlObject[];
  moreObjects: boolean;
  navigatorSchema?: string;
  selected: SqlObject | null;
  columns: SqlRows | null;
  section: SqlSection;
  details: SqlRows | null;
  connectRequest: string | null;
  columnRequest: string | null;
  connected: boolean;
  reconnectAttempt: number;
  statusError: string;
  history: SqlHistoryEntry[];
}

const workspaces = shallowReactive(new Map<string, SqlWorkspaceState>());
export const sqlQueryBusy = computed(() => Array.from(workspaces.values()).some(
  state => state.tabs.some(tab => tab.pending !== null),
));
export function sqlImportBlocked() {
  return sqlQueryBusy.value || Array.from(workspaces.values()).some(
    state => state.connectRequest || state.tabs.some(tab => tab.transaction),
  );
}

export async function disconnectWorkspaces() {
  await Promise.allSettled(Array.from(workspaces.keys(), id => disconnectSql(id)));
}

export const dockKey = (id: string) => "gitstream:sql-dock:" + id;

export function makeSqlTab(name: string, sql = "SELECT 1;"): SqlTab {
  return { id: crypto.randomUUID(), name, sql, result: null, pending: null };
}

export function findSqlWorkspace(id: string) {
  return workspaces.get(id);
}

export function isSqlTabInspecting(tab: SqlTab, state: SqlWorkspaceState) {
  return !!(state.columnRequest && state.selected && tab.preview && objectKey(state.selected) === objectKey(tab.preview));
}

export function sqlWorkspace(id: string, title: string): SqlWorkspaceState {
  const prior = workspaces.get(id);
  if (prior) return prior;
  const tab = makeSqlTab(title);
  let layout: string | null = null;
  try { layout = localStorage.getItem(dockKey(id)); } catch { /* Session only. */ }
  const state = reactive<SqlWorkspaceState>({
    tabs: [tab], current: tab.id, objects: [], moreObjects: false, selected: null, columns: null, section: "columns", details: null,
    dock: moveNavigatorToSources(restoreDock(layout, tab.id)),
    connectRequest: null, columnRequest: null, connected: false, reconnectAttempt: 0,
    statusError: "", history: [],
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
  state.navigatorSchema = undefined;
  state.selected = null;
  state.columns = null;
  state.details = null;
  state.statusError = "";
  for (const tab of state.tabs) {
    tab.pending = null;
    tab.result = null;
    tab.preview = tab.page = tab.session = tab.results = tab.executed = undefined;
    tab.namespace = tab.tableSection = undefined;
    tab.elapsed = undefined;
    tab.transaction = tab.manual = false;
  }
}

const idleInterval = 15000;
const retryDelays = [1000, 2000, 4000];

export function sqlConnectionRetrying(state: SqlWorkspaceState) {
  return state.reconnectAttempt > 0 && state.reconnectAttempt <= retryDelays.length;
}

export function monitorSqlConnection(state: SqlWorkspaceState, source: () => SqlNode) {
  const { i18n } = useI18n();
  const log = useSqlLog(source().id);
  const retrying = computed(() => sqlConnectionRetrying(state));

  function connectionError(message: string) {
    log.notify({ kind: "error", title: i18n.value.sql.databaseFailed, text: source().name + "\n" + message });
  }

  function failed(error: unknown, interrupted = false) {
    const message = String(error);
    if (!source().profile.ssh || !message.startsWith("SSH: ")) return false;
    if (state.connected) {
      const details = interrupted ? i18n.value.sql.interrupted : message;
      log.notify({ kind: "warning", title: i18n.value.sql.sshLost, text: source().name + "\n" + details });
      state.reconnectAttempt = 1;
    } else if (!retrying.value) {
      connectionError(message);
    }
    state.connected = false;
    state.statusError = message;
    return true;
  }

  function restored() {
    if (state.reconnectAttempt) {
      log.notify({ kind: "success", title: i18n.value.sql.sshRestored, text: source().name });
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
      const sshFailure = failed(error);
      if (!sshFailure || /permission denied|host key verification failed/i.test(String(error))) {
        state.connected = false;
        state.statusError = String(error);
        state.reconnectAttempt = retryDelays.length + 1;
      } else if (attempt) {
        state.reconnectAttempt = attempt + 1;
      }
      if (!sshFailure || (attempt && !retrying.value)) connectionError(String(error));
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

  return { failed, restored, retrying, connectionError };
}

export function forgetSqlWorkspace(id: string) {
  resetSqlConnection(id);
  workspaces.delete(id);
  forgetSqlLog(id);
  localStorage.removeItem("gitstream:sql-queries:" + id);
  localStorage.removeItem(dockKey(id));
}
