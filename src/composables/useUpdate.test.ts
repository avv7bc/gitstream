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
  const done = update.checkForUpdate();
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

it("persists automatic download preference and defers only the selected version", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const update = await createUpdate();
  update.setAutoDownload(false);
  await update.checkForUpdate();
  update.dismissUpdate();
  vi.resetModules();
  const reopened = await createUpdate();
  await reopened.checkForUpdate();
  expect(reopened.showUpdate.value).toBe(false);
  expect(reopened.autoDownload.value).toBe(false);
  invoke.mockResolvedValueOnce({ version: "10.0.0", install_kind: "appimage" });
  await reopened.checkForUpdate();
  expect(reopened.showUpdate.value).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("rechecks pending assets after 15 minutes and stops with the app", async () => {
  vi.useFakeTimers();
  const update = await createUpdate();
  invoke.mockResolvedValueOnce({ version: "4", assets_pending: true }).mockResolvedValueOnce(null);
  const stop = update.startUpdateChecks();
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
