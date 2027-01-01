import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommitInfo } from "@/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/composables/useProgress", () => ({ invoke, logError: vi.fn() }));

import { useLog } from "./useLog";
import { useRepo } from "./useRepo";

const { repoPath } = useRepo();
const log = useLog();

function row(oid: string): CommitInfo {
  return {
    oid, short_oid: oid, message: oid, author: "", author_email: "", date: "",
    parents: [], refs: [], column: 0, lines: [], unpushed: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}

function result(oid: string, exact = true) {
  return { commits: [row(oid)], exact, ambiguous: false, next_offset: null };
}

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset().mockResolvedValue(null);
  repoPath.value = "/first";
});

afterEach(() => {
  repoPath.value = null;
  vi.useRealTimers();
});

describe("history search", () => {
  it("opens a revision outside the loaded graph and preserves its details during refresh", async () => {
    invoke.mockImplementation((name: string) => Promise.resolve(
      name === "search_history" ? result("old")
        : name === "get_graph_page" ? { commits: [row("new")], has_more: false }
        : 10,
    ));
    await log.refresh();
    log.setHistoryQuery("HEAD~500");
    await vi.advanceTimersByTimeAsync(200);
    expect(log.commits.value.map(c => c.oid)).toEqual(["new"]);
    expect(log.selectedCommit.value).toBe("old");
    expect(log.selectedCommitInfo.value?.message).toBe("old");
    await log.refresh();
    expect(log.selectedCommit.value).toBe("old");
    log.clearSearch();
    expect(log.selectedCommit.value).toBe("new");
  });

  it("ignores delayed results from an earlier query and a previous repository", async () => {
    const earlier = deferred<ReturnType<typeof result>>();
    const previousRepo = deferred<ReturnType<typeof result>>();
    invoke.mockImplementation((_name: string, args: { query: string; repoPath?: string }) => {
      if (args.query === "earlier") return earlier.promise;
      if (args.query === "pending") return previousRepo.promise;
      return Promise.resolve(result("current"));
    });
    log.setHistoryQuery("earlier");
    await vi.advanceTimersByTimeAsync(200);
    log.setHistoryQuery("current");
    await vi.advanceTimersByTimeAsync(200);
    earlier.resolve(result("outdated"));
    await vi.advanceTimersByTimeAsync(1);
    expect(log.historyResults.value.map(c => c.oid)).toEqual(["current"]);
    expect(log.selectedCommit.value).toBe("current");

    log.setHistoryQuery("pending");
    await vi.advanceTimersByTimeAsync(200);
    repoPath.value = "/second";
    previousRepo.resolve(result("outdated"));
    await vi.advanceTimersByTimeAsync(1);
    expect(log.historyResults.value).toEqual([]);
    expect(log.selectedCommit.value).toBeNull();
    expect(log.historyPending.value).toBe(false);
  });

  it("opens the first text match on Enter even if the request has not finished", async () => {
    invoke.mockResolvedValue(result("match", false));
    log.setHistoryQuery("message");
    log.openHistoryResult();
    await vi.advanceTimersByTimeAsync(10);
    expect(log.selectedCommit.value).toBe("match");
    expect(invoke.mock.calls.filter(([name]) => name === "search_history")).toHaveLength(1);
  });
});


describe("graph pagination", () => {
  it("requests only the next offset and skips pages when refs are unchanged", async () => {
    const page = (offset: number) => ({
      commits: Array.from({ length: 500 }, (_, i) => row(String(i + offset))),
      has_more: offset === 0,
    });
    invoke.mockImplementation((name: string, args: { offset?: number }) =>
      Promise.resolve(name === "get_graph_page" ? page(args.offset!) : 40),
    );
    await log.refresh();
    await log.loadMore();
    await log.refresh();
    expect(invoke.mock.calls.filter(([name]) => name === "get_graph_page").map(([, args]) => args.offset))
      .toEqual([0, 500]);
    expect(new Set(log.commits.value.map(c => c.oid)).size).toBe(1000);
  });

  it("keeps the selection on refresh and ignores a pending page from the previous snapshot", async () => {
    const oldPage = deferred<{ commits: CommitInfo[]; has_more: boolean }>();
    let id = 40;
    const initial = Array.from({ length: 500 }, (_, i) => row(String(i)));
    invoke.mockImplementation((name: string, args: { id?: number; offset?: number }) => {
      if (name !== "get_graph_page") return Promise.resolve(id);
      if (args.id === 40 && args.offset === 500) return oldPage.promise;
      return Promise.resolve({ commits: initial, has_more: true });
    });
    await log.refresh();
    log.selectedCommit.value = "250";
    const pending = log.loadMore();
    id = 41;
    await log.refresh();
    oldPage.resolve({ commits: [row("stale")], has_more: false });
    await pending;
    expect(log.commits.value.length).toBe(500);
    expect(log.selectedCommit.value).toBe("250");
    expect(log.hasMore.value).toBe(true);
    expect(log.isLoadingMore.value).toBe(false);
  });
});

it("replaces active search results when a fetch changes the graph snapshot", async () => {
  let snapshot = 20;
  invoke.mockImplementation(async (name: string) => {
    if (name === "open_graph_history") return snapshot;
    if (name === "get_graph_page") return { commits: [row("head")], has_more: false };
    return result(String(snapshot), false);
  });
  await log.refresh();
  log.setHistoryQuery("feature");
  await vi.advanceTimersByTimeAsync(200);
  expect(log.historyResults.value.map(c => c.oid)).toEqual(["20"]);
  await log.refresh();
  expect(invoke.mock.calls.filter(([name]) => name === "search_history")).toHaveLength(1);
  snapshot++;
  await log.refresh();
  await vi.advanceTimersByTimeAsync(200);
  expect(log.historyResults.value.map(c => c.oid)).toEqual(["21"]);
});

it("bounds the resident graph and restores evicted pages in either direction", async () => {
  invoke.mockImplementation(async (name: string, args: {offset: number}) =>
    name !== "get_graph_page" ? 41 : {
      commits: Array.from({ length: 500 }, (_, i) => row(String(args.offset + i))),
      has_more: args.offset < 9500,
    });
  await log.refresh();
  log.selectedCommit.value = "20";
  for (let i = 1; i < 20; i++) await log.loadMore();
  expect(log.commits.value.length).toBeLessThanOrEqual(2500);
  expect(log.graphCount.value).toBe(10000);
  expect(log.selectedCommitInfo.value?.oid).toBe("20");
  await log.ensureGraphPage(0);
  expect(log.commits.value[0].oid).toBe("0");
  await log.ensureGraphPage(9700);
  expect(log.commits.value[9700 - log.graphStart.value].oid).toBe("9700");
  expect(log.hasMore.value).toBe(false);
});

it("restores a tab with a selection outside the visible graph window without opening search", async () => {
  const oid = "e".repeat(40);
  invoke.mockImplementation(async (name: string) => name === "get_graph_window" ? {
    commits: Array.from({ length: 1000 }, (_, i) => row(String(4000 + i))),
    count: 5000, start: 4000, first: row("0"), selected: row(oid), head_index: 0, has_more: true,
  } : 41);
  await log.refresh(undefined, 5000, oid);
  expect(invoke.mock.calls.filter(([name]) => name === "get_graph_page")).toHaveLength(0);
  expect(log.graphStart.value).toBe(4000);
  await log.restoreCommit(oid);
  expect(log.selectedCommitInfo.value?.oid).toBe(oid);
  expect(log.historyActive.value).toBe(false);
});

it("reads a Shift selection across evicted pages without replacing the viewport", async () => {
  invoke.mockImplementation(async (name: string, args: {offset: number}) =>
    name !== "get_graph_page" ? 41 : {
      commits: Array.from({ length: 500 }, (_, i) => row(String(args.offset + i))),
      has_more: true,
    });
  await log.refresh();
  for (let i = 1; i < 10; i++) await log.loadMore();
  const ids = await log.readGraphRange(498, 4502, c => c.oid);
  expect(ids).toEqual(Array.from({ length: 4004 }, (_, i) => String(i + 498)));
  expect(log.graphStart.value).toBe(2500);
  expect(log.commits.value).toHaveLength(2500);
});

it("previews slow searches, then replaces local matches and applies Enter to the final result", async () => {
  const pending = deferred<ReturnType<typeof result>>();
  invoke.mockImplementation((name: string) => name === "search_history" ? pending.promise
    : Promise.resolve(name === "get_graph_page" ? { commits: [row("local")], has_more: false } : 10));
  await log.refresh();
  log.setHistoryQuery("loc");
  await vi.advanceTimersByTimeAsync(80);
  expect(invoke.mock.calls[invoke.mock.calls.length - 1]?.[0]).toBe("search_history");
  await vi.advanceTimersByTimeAsync(160);
  expect(log.historyResults.value.map(c => c.oid)).toEqual(["local"]);
  expect(log.historyPending.value).toBe(true);
  log.openHistoryResult();
  pending.resolve(result("global", false));
  await vi.advanceTimersByTimeAsync(1);
  expect(log.historyResults.value.map(c => c.oid)).toEqual(["global"]);
  expect(log.selectedCommit.value).toBe("global");
});

it("keeps a longer debounce for short scans", async () => {
  invoke.mockClear().mockResolvedValue(result("ok"));
  log.setHistoryQuery("яя");
  await vi.advanceTimersByTimeAsync(150);
  expect(invoke).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(35);
  expect(invoke).toHaveBeenCalledOnce();
});
