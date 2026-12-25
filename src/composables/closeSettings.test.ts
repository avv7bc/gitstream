import "vue";
import { afterEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./useProgress", () => ({ invoke }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("defaults old profiles to closing to tray and saves opting out on immediate exit", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { documentElement: { style: { setProperty() {}, removeProperty() {} } } });
  invoke.mockResolvedValueOnce({ language: "ru" }).mockResolvedValue(undefined);
  const settings = (await import("./useSettings")).useSettings();
  await vi.advanceTimersByTimeAsync(0);
  expect(settings.closeToTray.value).toBe(true);
  settings.closeToTray.value = false;
  await vi.advanceTimersByTimeAsync(0);
  await settings.flushSettings();
  expect(invoke).toHaveBeenLastCalledWith("set_settings", {
    settings: expect.objectContaining({ close_to_tray: false, language: "ru" }),
  });
});
