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
      name === "search_history" ? result("old") : [row("new")],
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
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
