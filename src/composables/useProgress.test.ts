import { describe, it, expect, vi, beforeEach } from "vitest";

// Модуль при импорте подписывается на события Tauri — в тестах это заглушки.
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import {
  networkProgressLog,
  logError,
  logNotice,
  logLineText,
  logErrorCount,
  clearLog,
  logOpen,
} from "./useProgress";

describe("лог Git output", () => {
  beforeEach(() => {
    clearLog();
    logOpen.value = false;
  });

  it("хранит время отдельным полем ts, текст — без таймстампа", () => {
    logNotice("Push done", ["line 1\nline 2"]);
    const [head, d1, d2] = networkProgressLog.value;
    expect(head.text).toBe("Push done");
    expect(head.ts).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    // строки деталей — без времени
    expect(d1).toEqual({ text: "line 1", isError: false });
    expect(d2).toEqual({ text: "line 2", isError: false });
  });

  it("logLineText восстанавливает прежний вид «[HH:MM:SS] текст»", () => {
    expect(logLineText({ text: "git fetch", ts: "12:34:56" })).toBe("[12:34:56] git fetch");
    expect(logLineText({ text: "detail" })).toBe("detail");
  });

  it("logError открывает панель и считается в logErrorCount (без строк деталей)", () => {
    logError("Push failed", ["rejected", "hint: pull first"]);
    logNotice("ok");
    expect(logOpen.value).toBe(true);
    expect(networkProgressLog.value[0]).toMatchObject({ text: "Push failed", isError: true });
    expect(logErrorCount.value).toBe(1);
    clearLog();
    expect(logErrorCount.value).toBe(0);
  });
});
