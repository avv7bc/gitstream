import { afterEach, expect, it, vi } from "vitest";
import { logNotice } from "./useProgress";
import { dismissToast, showMailToast, useToasts } from "./useToast";
import { forgetSqlLog, useSqlLog } from "./useSqlLog";

vi.mock("./useProgress", () => ({ logNotice: vi.fn() }));

const { toasts } = useToasts();

afterEach(() => {
  for (const toast of toasts.value) dismissToast(toast.id);
  forgetSqlLog("first");
  forgetSqlLog("second");
  vi.unstubAllGlobals();
});

it("retains a SQL notification after dismissal only in the originating session log", () => {
  const write = vi.fn();
  vi.stubGlobal("localStorage", { setItem: write });
  const first = useSqlLog("first");
  const message = { kind: "error", title: "Connection failed", text: "Warehouse\nSSH: early eof\nConnection timed out" } as const;
  first.notify(message);
  expect(toasts.value).toHaveLength(1);
  expect(toasts.value[0]).toMatchObject(message);
  dismissToast(toasts.value[0].id);
  showMailToast({ title: "Private message" });
  expect(useSqlLog("first").entries).toEqual([expect.objectContaining({ ...message, time: expect.any(Number) })]);
  expect(useSqlLog("second").entries).toEqual([]);
  expect(logNotice).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  forgetSqlLog("first");
  expect(useSqlLog("first").entries).toEqual([]);
});

it("bounds activity, puts new entries first and clears only this source", () => {
  const log = useSqlLog("first");
  useSqlLog("second").notify({ title: "Other source" });
  for (let n = 0; n <= 200; n++) log.record({ title: String(n) });
  expect(log.entries).toHaveLength(200);
  expect(log.entries[0].title).toBe("200");
  expect(log.entries[199].title).toBe("1");
  log.clear();
  expect(log.entries).toEqual([]);
  expect(useSqlLog("second").entries).toHaveLength(1);
  expect(toasts.value).toHaveLength(1);
});

it("records row counts and elapsed time without retaining result data or adding routine toasts", () => {
  const log = useSqlLog("first");
  const rows = { columns: [{ name: "secret", dataType: null }], rows: [["private"]], affected: null, truncated: false };
  log.queryResult(rows, 12.4);
  log.queryResult({ columns: [], rows: [], affected: 0, truncated: false }, 6);
  expect(log.entries).toMatchObject([
    { kind: "success", summary: "Rows affected: 0 · 6 ms" },
    { kind: "success", summary: "Rows: 1 · 12 ms" },
  ]);
  expect(JSON.stringify(log.entries)).not.toMatch(/secret|private/);
  expect(toasts.value).toHaveLength(0);
  log.queryResult({ ...rows, truncated: true }, 34);
  log.queryResult({ columns: [], rows: [], affected: null, truncated: false }, 5);
  expect(log.entries).toHaveLength(4);
  expect(log.entries[1]).toMatchObject({ kind: "warning", summary: "Rows: 1+ · 34 ms" });
  expect(toasts.value.map(t => t.title)).toEqual(["Result limit reached", "Query completed"]);
});
