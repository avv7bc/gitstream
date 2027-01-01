import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/composables/useProgress", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  });
});

afterEach(() => vi.unstubAllGlobals());

it("restores tab order, worktree parent, selected file and viewport", async () => {
  const { useRepoTabs } = await import("./useRepoTabs");
  const session = useRepoTabs();
  session.openTab("/main", null, "Project");
  session.openTab("/worktree", "/main");
  session.openTab("/main", null);
  const view = {
    commit: "__worktree__", file: "shared.txt", side: "staged" as const,
    scrollTop: 14000, minimumRows: 690, query: "message", searchScrollTop: 120,
  };
  session.saveView("/worktree", view);

  vi.resetModules();
  const restored = (await import("./useRepoTabs")).useRepoTabs();
  expect(restored.tabs.value).toEqual([
    { path: "/main", name: "Project", worktreeParent: null },
    { path: "/worktree", name: "worktree", worktreeParent: "/main" },
  ]);
  expect(restored.readView("/worktree")).toEqual(view);
  expect(restored.closeTab("/worktree")?.path).toBe("/main");
  expect(restored.readView("/worktree")).toEqual(view);
});

it("keeps commit drafts independent and deletes only the submitted draft", async () => {
  const { useRepo } = await import("./useRepo");
  const { useCommitDraft } = await import("./useRepoTabs");
  const { repoPath } = useRepo();
  const { message, clearDraft } = useCommitDraft();
  repoPath.value = "/a";
  message.value = "draft A";
  repoPath.value = "/b";
  message.value = "draft B";
  clearDraft("/a", "older message");
  repoPath.value = "/a";
  expect(message.value).toBe("draft A");

  vi.resetModules();
  const restoredRepo = (await import("./useRepo")).useRepo();
  const restoredDraft = (await import("./useRepoTabs")).useCommitDraft();
  restoredRepo.repoPath.value = "/a";
  expect(restoredDraft.message.value).toBe("draft A");
  restoredDraft.clearDraft("/a", "draft A");
  expect(restoredDraft.message.value).toBe("");
  restoredRepo.repoPath.value = "/b";
  expect(restoredDraft.message.value).toBe("draft B");
});
