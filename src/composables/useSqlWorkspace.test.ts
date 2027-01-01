import { afterEach, expect, it, vi } from "vitest";
import { cancelSql } from "./useSqlSources";
import { forgetSqlWorkspace, resetSqlConnection, sqlWorkspace } from "./useSqlWorkspace";

vi.mock("./useSqlSources", () => ({ cancelSql: vi.fn(async () => {}) }));

afterEach(() => {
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
  state.tabs[0].result = { rows: [["old"]], columns: [], affected: null, truncated: false };
  resetSqlConnection("source");
  const reopened = sqlWorkspace("source", "Query");
  expect(reopened).toMatchObject({
    connected: false, objects: [], selected: null, columns: null, columnRequest: null,
    tabs: [{ pending: null, sql: "select 42", result: null }],
  });
  expect(cancelSql).toHaveBeenCalledWith("pending");
  expect(cancelSql).toHaveBeenCalledWith("columns");
});
