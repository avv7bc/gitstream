import { afterEach, expect, it, vi } from "vitest";
import { createRepoPoll, handleWindowClose } from "./tray";

afterEach(() => vi.useRealTimers());

it("pauses Git polling in the tray and refreshes immediately on return", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  const poll = createRepoPoll(refresh);
  await vi.advanceTimersByTimeAsync(1000);
  expect(refresh).toHaveBeenCalledTimes(1);
  poll.pause();
  await vi.advanceTimersByTimeAsync(10000);
  expect(refresh).toHaveBeenCalledTimes(1);
  poll.resume();
  poll.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(refresh).toHaveBeenCalledTimes(3);
  poll.pause();
});

it("does not start overlapping Git refreshes when restored during an active poll", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const refresh = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const poll = createRepoPoll(refresh);
  await vi.advanceTimersByTimeAsync(1000);
  poll.pause();
  poll.resume();
  await vi.advanceTimersByTimeAsync(5000);
  expect(refresh).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(1000);
  expect(refresh).toHaveBeenCalledTimes(2);
  poll.pause();
  finish();
  await vi.advanceTimersByTimeAsync(3000);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it.each([
  { modal: true, enabled: true, available: true, hides: 0, quits: 0 },
  { modal: false, enabled: true, available: true, hides: 1, quits: 0 },
  { modal: false, enabled: false, available: true, hides: 0, quits: 1 },
  { modal: false, enabled: true, available: false, hides: 1, quits: 1 },
])("handles close with modal=$modal, enabled=$enabled, available=$available", async ({ modal, enabled, available, hides, quits }) => {
  const preventDefault = vi.fn();
  const hide = vi.fn(async () => available);
  const cleanup = vi.fn(async () => {});
  await handleWindowClose({ preventDefault }, modal, enabled, hide, cleanup);
  expect(preventDefault).toHaveBeenCalledTimes(1 - quits);
  expect(hide).toHaveBeenCalledTimes(hides);
  expect(cleanup).toHaveBeenCalledTimes(quits);
});

it("backs off when idle, reacts to activity and never wakes in the tray", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  const poll = createRepoPoll(refresh);
  await vi.advanceTimersByTimeAsync(60000);
  expect(refresh.mock.calls.length).toBeLessThan(15);
  const idle = refresh.mock.calls.length;
  poll.activity();
  await vi.advanceTimersByTimeAsync(1000);
  expect(refresh).toHaveBeenCalledTimes(idle + 1);
  poll.pause();
  poll.activity();
  await vi.advanceTimersByTimeAsync(30000);
  expect(refresh).toHaveBeenCalledTimes(idle + 1);
});
