import { afterEach, expect, it, vi } from "vitest";
import { useRepo } from "./useRepo";
import { useBranches } from "./useBranches";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("./useProgress", () => ({ invoke }));
vi.mock("./useSettings", () => ({ useSettings: () => ({}) }));

const { repoPath } = useRepo();
const { branches, refresh, remotes } = useBranches();
afterEach(() => {
  repoPath.value = null;
  vi.useRealTimers();
});

it("reuses branch metadata on idle ticks and invalidates on refs, config or timeout", async () => {
  vi.useFakeTimers();
  repoPath.value = "/repo";
  let stamp = "initial";
  invoke.mockImplementation(async (name: string) => {
    if (name === "get_branch_stamp") return stamp;
    if (name === "get_branches") return [{ is_current: true, worktree: { dirty: false } }];
    if (name === "get_remote_urls") return [{ name: "origin" }, { name: "origin" }];
    return [];
  });
  const poll = (graphChanged = false) => refresh({ silent: true }, true, { graphChanged });
  await refresh();
  expect(remotes.value).toEqual(["origin"]);
  invoke.mockClear();
  await poll();
  expect(invoke).toHaveBeenCalledOnce();
  expect(branches.value[0].worktree?.dirty).toBe(true);
  await poll(true);
  stamp = "new config";
  await poll();
  await vi.advanceTimersByTimeAsync(30_001);
  await poll();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_branches")).toHaveLength(3);
  expect(invoke.mock.calls.some(([cmd]) => cmd === "get_remotes")).toBe(false);
});
