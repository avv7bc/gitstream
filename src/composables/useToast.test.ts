import { expect, it, vi } from "vitest";
import { logNotice } from "./useProgress";
import { dismissToast, showMailToast, showSqlToast, showToast, useToasts } from "./useToast";

vi.mock("./useProgress", () => ({ logNotice: vi.fn() }));

it("dismisses a regular notification after its action", () => {
  const { toasts, runToastAction } = useToasts();
  const run = vi.fn();
  const id = showToast({ title: "Fetch", action: { label: "Retry", run } });
  runToastAction(toasts.value.find(t => t.id === id)!);
  expect(run).toHaveBeenCalledOnce();
  expect(toasts.value.some(t => t.id === id)).toBe(false);
  vi.mocked(logNotice).mockClear();
});

it("shows mail notifications without copying private details to Git output", () => {
  const { toasts } = useToasts();
  const id = showMailToast({ title: "user@example.com", text: "Private subject" });
  expect(toasts.value.find(t => t.id === id)?.text).toBe("Private subject");
  expect(logNotice).not.toHaveBeenCalled();
  dismissToast(id);

  const gitId = showToast({ title: "Fetch", text: "origin" });
  expect(logNotice).toHaveBeenCalledWith("Fetch", ["origin"], false);
  dismissToast(gitId);
});

it("shows SQL errors in the toast stack without copying driver details to Git output", () => {
  const { toasts } = useToasts();
  vi.mocked(logNotice).mockClear();
  const id = showSqlToast({ kind: "error", title: "SQL", text: "Connection failed" });
  expect(toasts.value.find(t => t.id === id)).toMatchObject({ kind: "error", text: "Connection failed" });
  expect(logNotice).not.toHaveBeenCalled();
  dismissToast(id);
});
