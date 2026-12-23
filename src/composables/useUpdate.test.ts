import { beforeEach, expect, it, vi } from "vitest";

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

async function startDownload() {
  const { useUpdate } = await import("./useUpdate");
  const update = useUpdate();
  const check = () => {
    const done = update.checkForUpdate();
    return vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("download_update")).then(() => ({ done }));
  };
  return { update, check, ...(await check()) };
}

it("reports download progress and shows the result even if progress was hidden", async () => {
  const { update, done } = await startDownload();
  expect(update.updateStage.value).toBe("downloading");
  expect(update.updateDismissed.value).toBe(false);
  onProgress!({ payload: { done: 5, total: 10 } });
  expect(update.updateProgress.value).toEqual({ done: 5, total: 10 });

  update.updateDismissed.value = true;
  finish();
  await done;
  expect(update.updateStage.value).toBe("installed");
  expect(update.updateDismissed.value).toBe(false);
  expect(unlisten).toHaveBeenCalledOnce();
});

it("shows the failure reason once, not after every retry", async () => {
  const { update, done, check } = await startDownload();
  update.updateDismissed.value = true;
  fail("no network");
  await done;
  expect(update.updateStage.value).toBe("available");
  expect(update.updateError.value).toContain("no network");
  expect(update.updateDismissed.value).toBe(false);

  update.updateDismissed.value = true;
  const retry = await check();
  fail("no network");
  await retry.done;
  expect(update.updateDismissed.value).toBe(true);
});

it("downloads even when progress events are unavailable", async () => {
  listen.mockRejectedValue("denied");
  const { update, done } = await startDownload();
  finish();
  await done;
  expect(update.updateStage.value).toBe("installed");
});
