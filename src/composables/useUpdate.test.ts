import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.fn();
let onProgress: ((event: { payload: unknown }) => void) | null = null;
const unlisten = vi.fn();
const listen = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: (...args: unknown[]) => listen(...args) }));
vi.mock("./useProgress", () => ({ logNotice: vi.fn(), logError: vi.fn() }));

let finish: () => void;
let fail: (reason: string) => void;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  onProgress = null;
  listen.mockImplementation(async (_event, handler) => {
    onProgress = handler;
    return unlisten;
  });
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "check_for_update") {
      return Promise.resolve({ version: "9.9.9", release_url: "", install_kind: "appimage", assets_pending: false });
    }
    if (cmd === "download_update") {
      return new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    }
    return Promise.resolve(null);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function createUpdate() {
  const { useUpdate } = await import("./useUpdate");
  return useUpdate();
}

async function startDownload() {
  const update = await createUpdate();
  await update.checkForUpdate();
  const done = update.downloadUpdate();
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("download_update"));
  return { update, done };
}

it("reports progress without installing or starting a second download", async () => {
  const { update, done } = await startDownload();
  expect(update.updateStage.value).toBe("downloading");
  onProgress!({ payload: { done: 5, total: 10 } });
  expect(update.percent.value).toBe(50);
  await update.checkForUpdate(true);
  await update.downloadUpdate();
  finish();
  await done;
  expect(update.updateStage.value).toBe("ready");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(unlisten).toHaveBeenCalledOnce();
});

it("retries the failed download and resets progress", async () => {
  const { update, done } = await startDownload();
  onProgress!({ payload: { done: 6, total: 10 } });
  fail("no network");
  await done;
  expect(update.updateStage.value).toBe("available");
  expect(update.updateError.value).toContain("no network");
  const retry = update.downloadUpdate();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(update.percent.value).toBeNull();
  finish();
  await retry;
  expect(update.updateError.value).toBe("");
  expect(update.updateStage.value).toBe("ready");
});

it("downloads even when progress events are unavailable", async () => {
  listen.mockRejectedValueOnce("denied");
  const { update, done } = await startDownload();
  finish();
  await done;
  expect(update.updateStage.value).toBe("ready");
});

it("shows a check failure separately from the current version and manual releases", async () => {
  const update = await createUpdate();
  invoke.mockRejectedValueOnce("HTTP 403").mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ version: "4", install_kind: "manual" });
  await update.checkForUpdate();
  expect(update.updateStage.value).toBe("checkFailed");
  expect(update.showUpdate.value).toBe(false);
  await update.checkForUpdate(true);
  expect(update.updateStage.value).toBe("current");
  expect(update.updateError.value).toBe("");
  await update.checkForUpdate(true);
  await update.downloadUpdate();
  expect(update.updateStage.value).toBe("available");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("persists dismissal only for the selected version", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const update = await createUpdate();
  await update.checkForUpdate();
  update.dismissUpdate();
  vi.resetModules();
  const reopened = await createUpdate();
  await reopened.checkForUpdate();
  expect(reopened.showUpdate.value).toBe(false);
  invoke.mockResolvedValueOnce({ version: "10.0.0", install_kind: "appimage" });
  await reopened.checkForUpdate();
  expect(reopened.showUpdate.value).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("rechecks pending assets after 15 minutes and stops with the app", async () => {
  vi.useFakeTimers();
  const update = await createUpdate();
  invoke.mockResolvedValueOnce({ version: "4", assets_pending: true }).mockResolvedValueOnce(null);
  const stop = update.startUpdateChecks(() => false, async () => true);
  await vi.advanceTimersByTimeAsync(0);
  expect(update.updateStage.value).toBe("pending");
  expect(update.showUpdate.value).toBe(false);
  await vi.advanceTimersByTimeAsync(900000);
  expect(update.updateStage.value).toBe("current");
  stop();
  await vi.advanceTimersByTimeAsync(21600000);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("checks for active operations before and after install, retries restart alone", async () => {
  const { update, done } = await startDownload();
  finish();
  await done;
  const prepare = vi.fn().mockResolvedValue(true);
  let busy = true;
  const apply = () => update.installAndRestart(() => busy, prepare);
  await apply();
  expect(update.updateStage.value).toBe("ready");
  busy = false;
  invoke.mockImplementationOnce(async () => { busy = true; });
  await apply();
  expect(update.updateStage.value).toBe("installed");
  expect(prepare).not.toHaveBeenCalled();
  busy = false;
  prepare.mockResolvedValueOnce(false);
  await apply();
  expect(update.updateStage.value).toBe("installed");
  invoke.mockRejectedValueOnce("restart failed");
  await apply();
  expect(update.updateError.value).toBe("restart failed");
  await apply();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "check_for_update", "download_update", "install_update", "restart_to_update", "restart_to_update",
  ]);
});

it("retains a cancelled package but requests another download after failed verification", async () => {
  const { update, done } = await startDownload();
  finish();
  await done;
  const apply = () => update.installAndRestart(() => false, async () => true);
  invoke.mockRejectedValueOnce("cancelled").mockRejectedValueOnce("invalid_download");
  await apply();
  expect(update.updateStage.value).toBe("ready");
  await apply();
  expect(update.updateStage.value).toBe("available");
  expect(invoke).not.toHaveBeenCalledWith("restart_to_update");
});

it("waits for one click, keeps the same toast through progress and restarts automatically", async () => {
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "gitstream-auto-download" ? "true" : null });
  const update = await createUpdate();
  const { toasts, runToastAction } = (await import("./useToast")).useToasts();
  const prepare = vi.fn(async () => true);
  const stop = update.startUpdateChecks(() => false, prepare);
  await vi.waitFor(() => expect(toasts.value).toHaveLength(1));
  const [notice] = toasts.value;
  expect(notice).toMatchObject({ timeout: 0, action: { label: "Update" } });
  expect(notice.title).toContain("9.9.9");
  expect(invoke.mock.calls).toEqual([["check_for_update"]]);
  runToastAction(notice);
  runToastAction(notice);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("download_update"));
  onProgress!({ payload: { done: 5, total: 10 } });
  await vi.waitFor(() => expect(toasts.value[0]).toMatchObject({ id: notice.id, progress: { percent: 50 } }));
  expect(toasts.value[0].action).toBeUndefined();
  finish();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("restart_to_update"));
  expect(prepare).toHaveBeenCalledOnce();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "check_for_update", "download_update", "install_update", "restart_to_update",
  ]);
  stop();
  expect(toasts.value).toHaveLength(0);
});

it("measures recent throughput, drops to zero on stalls and resets the meter on retry", async () => {
  vi.useFakeTimers();
  const update = await createUpdate();
  const { toasts, runToastAction } = (await import("./useToast")).useToasts();
  const stop = update.startUpdateChecks(() => false, async () => true);
  const mb = 1024 ** 2;
  const report = (done: number) => onProgress!({ payload: { done, total: 10 * mb } });
  const transfer = () => toasts.value[0].progress?.transfer;
  await vi.advanceTimersByTimeAsync(0);
  const timers = vi.getTimerCount();
  runToastAction(toasts.value[0]);
  await vi.advanceTimersByTimeAsync(1000);
  report(0);
  await vi.advanceTimersByTimeAsync(400);
  report(mb);
  await vi.advanceTimersByTimeAsync(100);
  expect(transfer()).toEqual({ done: mb, total: 10 * mb, bytesPerSecond: 2 * mb });
  await vi.advanceTimersByTimeAsync(500);
  expect(transfer()?.bytesPerSecond).toBe(mb);
  await vi.advanceTimersByTimeAsync(1500);
  expect(transfer()?.bytesPerSecond).toBe(0);
  fail("interrupted");
  await vi.advanceTimersByTimeAsync(0);
  expect(transfer()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(timers);
  runToastAction(toasts.value[0]);
  await vi.advanceTimersByTimeAsync(0);
  report(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(transfer()).toEqual({ done: 0, total: 10 * mb, bytesPerSecond: null });
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(transfer()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(timers);
  stop();
});

it("keeps a dismissed version hidden until manual check, and never starts a download on close", async () => {
  vi.useFakeTimers();
  const update = await createUpdate();
  const { toasts, dismissToast } = (await import("./useToast")).useToasts();
  const stop = update.startUpdateChecks(() => false, async () => true);
  await vi.advanceTimersByTimeAsync(15000);
  expect(toasts.value).toHaveLength(1);
  dismissToast(toasts.value[0].id);
  await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
  expect(toasts.value).toHaveLength(0);
  await update.checkForUpdate(true);
  expect(toasts.value).toHaveLength(1);
  expect(invoke.mock.calls.every(([cmd]) => cmd === "check_for_update")).toBe(true);
  stop();
});

it("waits for other work and resumes automatically, but retries a failed restart only on request", async () => {
  const update = await createUpdate();
  const { ref, nextTick } = await import("vue");
  const { toasts } = (await import("./useToast")).useToasts();
  const busy = ref(true);
  const prepare = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const stop = update.startUpdateChecks(() => busy.value, prepare);
  await vi.waitFor(() => expect(toasts.value).toHaveLength(1));
  toasts.value[0].action!.run();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("download_update"));
  finish();
  await vi.waitFor(() => expect(update.updateStage.value).toBe("ready"));
  expect(invoke).not.toHaveBeenCalledWith("install_update");
  busy.value = false;
  await vi.waitFor(() => expect(toasts.value[0].action?.label).toBe("Retry"));
  expect(invoke).toHaveBeenCalledWith("install_update");
  expect(invoke).not.toHaveBeenCalledWith("restart_to_update");
  busy.value = true;
  await nextTick();
  busy.value = false;
  await nextTick();
  expect(prepare).toHaveBeenCalledOnce();
  busy.value = true;
  await nextTick();
  toasts.value[0].action!.run();
  await nextTick();
  expect(toasts.value[0].progress).toBeDefined();
  busy.value = false;
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("restart_to_update"));
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "check_for_update", "download_update", "install_update", "restart_to_update",
  ]);
  stop();
});

it("opens the release page on a system without a supported installer", async () => {
  const update = await createUpdate();
  const { toasts } = (await import("./useToast")).useToasts();
  const url = "https://github.com/avv7bc/gitstream/releases/tag/v9.9.9";
  invoke.mockResolvedValueOnce({ version: "9.9.9", install_kind: "manual", release_url: url });
  const stop = update.startUpdateChecks(() => false, async () => true);
  await vi.waitFor(() => expect(toasts.value).toHaveLength(1));
  toasts.value[0].action!.run();
  expect(invoke.mock.calls).toEqual([["check_for_update"], ["open_url", { url }]]);
  stop();
});
