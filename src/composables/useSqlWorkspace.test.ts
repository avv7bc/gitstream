import { afterEach, expect, it, vi } from "vitest";
import { effectScope, nextTick } from "vue";
import { useSqlLog } from "./useSqlLog";
import { showSqlToast } from "./useToast";
import { cancelSql, executeSql, disconnectSql } from "./useSqlSources";
import { forgetSqlWorkspace, resetSqlConnection, sqlWorkspace, monitorSqlConnection, sqlQueryBusy, sqlImportBlocked, disconnectWorkspaces } from "./useSqlWorkspace";

vi.mock("./useSqlSources", () => ({
  canShareSsh: true, cancelSql: vi.fn(async () => {}), disconnectSql: vi.fn(async () => {}), executeSql: vi.fn(),
}));
vi.mock("./useToast", () => ({ showSqlToast: vi.fn() }));
let scope: ReturnType<typeof effectScope> | undefined;

afterEach(() => {
  scope?.stop();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.mocked(executeSql).mockReset();
  forgetSqlWorkspace("source");
  vi.unstubAllGlobals();
});

it("invalidates inactive source metadata and pending results after editing the connection, keeping the editor", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, removeItem: vi.fn() });
  const state = sqlWorkspace("source", "Query");
  const table = { schema: "old", name: "sample", kind: "table" };
  state.connected = true;
  state.objects = [table];
  state.selected = table;
  state.columnRequest = "columns";
  state.tabs[0].sql = "select 42";
  state.tabs[0].pending = "pending";
  expect(sqlQueryBusy.value).toBe(true);
  state.tabs[0].result = { rows: [["old"]], columns: [], affected: null, truncated: false };
  resetSqlConnection("source");
  expect(sqlQueryBusy.value).toBe(false);
  const reopened = sqlWorkspace("source", "Query");
  expect(reopened).toMatchObject({
    connected: false, objects: [], selected: null, columns: null, columnRequest: null,
    tabs: [{ pending: null, sql: "select 42", result: null }],
  });
  expect(cancelSql).toHaveBeenCalledWith("pending");
  expect(cancelSql).toHaveBeenCalledWith("columns");
});

function connectedSource() {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null, removeItem: vi.fn() });
  const state = sqlWorkspace("source", "Query");
  state.connected = true;
  const source = {
    type: "sql", id: "source", name: "Warehouse",
    profile: { id: "source", engine: "clickhouse", security: "off", readOnly: false, savedPassword: false,
      ssh: { host: "ssh", user: "test", port: 22, auth: "agent" } },
  } as const;
  scope = effectScope();
  const link = scope.run(() => monitorSqlConnection(state, () => source))!;
  return { state, link };
}

it("announces one loss, reconnects with probes and never replays SQL", async () => {
  const { state, link } = connectedSource();
  state.objects = [{ schema: "demo", name: "sample", kind: "table" }];
  state.tabs[0].sql = "INSERT INTO demo VALUES (1)";
  vi.mocked(executeSql).mockRejectedValueOnce("SSH: unavailable")
    .mockResolvedValueOnce({ columns: [], rows: [], affected: null, truncated: false });
  expect(link.failed("syntax error")).toBe(false);
  expect(link.failed("SQL query cancelled")).toBe(false);
  link.failed("SSH: broken pipe");
  link.failed("SSH: reset");
  expect(state.connected).toBe(false);
  await nextTick();
  await vi.advanceTimersByTimeAsync(3100);
  expect(executeSql).toHaveBeenCalledTimes(2);
  expect(vi.mocked(executeSql).mock.calls.every(call => call[1].kind === "probe")).toBe(true);
  expect(state.connected).toBe(true);
  expect(state.tabs[0].sql).toContain("INSERT");
  expect(state.objects).toEqual([{ schema: "demo", name: "sample", kind: "table" }]);
  expect(showSqlToast).toHaveBeenCalledTimes(2);
  expect(useSqlLog("source").entries.map(entry => entry.kind)).toEqual(["success", "warning"]);
});

it("limits retries and leaves manual reconnect available", async () => {
  const { link, state } = connectedSource();
  vi.mocked(executeSql).mockRejectedValue("SSH: refused");
  link.failed("SSH: lost");
  await nextTick();
  await vi.advanceTimersByTimeAsync(90000);
  expect(disconnectSql).toHaveBeenCalledTimes(3);
  expect(executeSql).toHaveBeenCalledTimes(3);
  expect(state.connected).toBe(false);
  expect(link.retrying.value).toBe(false);
  expect(state.statusError).toContain("refused");
  expect(showSqlToast).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "error", text: expect.stringContaining("refused") }));
});

it("cancels a stalled heartbeat and stops retrying after manual disconnect", async () => {
  const { state } = connectedSource();
  vi.mocked(executeSql).mockImplementation(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(21100);
  expect(cancelSql).toHaveBeenCalledOnce();
  expect(state.connected).toBe(false);
  resetSqlConnection("source");
  await nextTick();
  await vi.advanceTimersByTimeAsync(60000);
  expect(executeSql).toHaveBeenCalledOnce();
});

it("stops a pending recovery when the workspace is unmounted", async () => {
  const { link } = connectedSource();
  link.failed("SSH: lost");
  await nextTick();
  scope?.stop();
  await vi.advanceTimersByTimeAsync(60000);
  expect(executeSql).not.toHaveBeenCalled();
});

it("keeps background probes out of active queries and ignores a late reply after reset", async () => {
  const { state } = connectedSource();
  let resolve!: (value: Awaited<ReturnType<typeof executeSql>>) => void;
  vi.mocked(executeSql).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  state.tabs[0].pending = "query";
  await nextTick();
  await vi.advanceTimersByTimeAsync(30000);
  expect(executeSql).not.toHaveBeenCalled();
  state.tabs[0].pending = null;
  await nextTick();
  await vi.advanceTimersByTimeAsync(15000);
  expect(executeSql).toHaveBeenCalledWith(expect.anything(), { kind: "probe" }, expect.any(String), { background: true });
  resetSqlConnection("source");
  await nextTick();
  resolve({ rows: [], columns: [], affected: null, truncated: false });
  await vi.advanceTimersByTimeAsync(30000);
  expect(cancelSql).toHaveBeenCalledOnce();
  expect(executeSql).toHaveBeenCalledOnce();
  expect(state.connected).toBe(false);
  expect(showSqlToast).not.toHaveBeenCalled();
});

it("requires manual sign-in when OpenSSH refuses unattended authentication", async () => {
  const { link, state } = connectedSource();
  vi.mocked(executeSql).mockRejectedValueOnce("SSH: Permission denied (publickey).");
  link.failed("SSH: closed");
  await nextTick();
  await vi.advanceTimersByTimeAsync(45000);
  expect(executeSql).toHaveBeenCalledOnce();
  expect(link.retrying.value).toBe(false);
  expect(state.statusError).toContain("Permission denied");
  expect(showSqlToast).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "error", text: expect.stringContaining("Permission denied") }));
  link.restored();
  expect(state.statusError).toBe("");
  expect(state.reconnectAttempt).toBe(0);
  expect(showSqlToast).toHaveBeenCalledTimes(3);
});

it("reports an initial SSH failure once without scheduling a reconnect", async () => {
  const { link, state } = connectedSource();
  state.connected = false;
  expect(link.failed("SSH: connection timed out")).toBe(true);
  await nextTick();
  await vi.advanceTimersByTimeAsync(30000);
  expect(executeSql).not.toHaveBeenCalled();
  expect(showSqlToast).toHaveBeenCalledOnce();
  resetSqlConnection("source");
  expect(useSqlLog("source").entries).toMatchObject([
    { kind: "error", text: "Warehouse\nSSH: connection timed out" },
  ]);
  forgetSqlWorkspace("source");
  expect(useSqlLog("source").entries).toEqual([]);
  expect(showSqlToast).toHaveBeenCalledWith(expect.objectContaining({
    kind: "error", text: expect.stringContaining("SSH: connection timed out"),
  }));
});


it("blocks settings import during a transaction and disconnects before reload", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null, removeItem: vi.fn() });
  const state = sqlWorkspace("source", "Query");
  state.tabs[0].transaction = true;
  expect(sqlImportBlocked()).toBe(true);
  state.tabs[0].transaction = false;
  expect(sqlImportBlocked()).toBe(false);
  await disconnectWorkspaces();
  expect(disconnectSql).toHaveBeenCalledWith("source");
});
