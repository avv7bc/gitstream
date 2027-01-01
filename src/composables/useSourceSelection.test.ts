import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RepoInfo } from "@/types";

const { invoke, open } = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }));
vi.mock("./useProgress", () => ({ invoke, logNotice: vi.fn() }));

const info = (path: string): RepoInfo => ({ path, current_branch: "main", head_oid: "a123" });

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  open.mockReset();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const repo = (await import("./useRepo")).useRepo();
  const mail = (await import("./useMail")).useMail();
  const { toasts } = (await import("./useToast")).useToasts();
  const node = { id: "r1", name: "wiki", path: "/wiki", branch: "old" };
  const nodes = [node, { id: "r2", name: "other", path: "/other", branch: "main" }];
  const sources = (await import("./useSourceSelection")).useSourceSelection(() => nodes);
  invoke.mockResolvedValueOnce(info("/current"));
  await repo.openRepo("/current");
  sources.selectMail("work");
  mail.query.value = "release";
  return { repo, mail, node, nodes, sources, toasts };
}

it("keeps mail selected and shows the path when the repository has disappeared", async () => {
  const { repo, mail, node, sources, toasts } = await setup();
  invoke.mockRejectedValueOnce("No such file or directory");
  await sources.selectRepo(node);
  expect(mail.mailActive.value).toBe(true);
  expect(mail.query.value).toBe("release");
  expect(sources.selectedId.value).toBe("");
  expect(mail.accountFilter.value).toEqual(new Set(["work"]));
  expect(repo.repoPath.value).toBe("/current");
  expect(sources.unavailable.value.has(node.path)).toBe(true);
  expect(toasts.value).toHaveLength(1);
  expect(toasts.value[0].kind).toBe("error");
  expect(toasts.value[0].text).toContain("/wiki");
  invoke.mockResolvedValueOnce(info("/wiki"));
  await sources.openRepoPath(node.path);
  expect(mail.mailActive.value).toBe(false);
  expect(repo.repoPath.value).toBe("/wiki");
  expect(sources.selectedId.value).toBe("r1");
  expect(sources.unavailable.value.has(node.path)).toBe(false);
  expect(node.branch).toBe("main");
  expect(toasts.value).toHaveLength(0);
});

it("validates the last active repository even when returning to the same path", async () => {
  const { mail, node, sources } = await setup();
  node.path = "/current";
  invoke.mockRejectedValueOnce("not a git repository");
  await sources.openRepoPath(node.path);
  expect(mail.mailActive.value).toBe(true);
  expect(sources.selectedId.value).toBe("");
  expect(sources.unavailable.value.has(node.path)).toBe(true);
});

it("ignores a slow repository check if the user picks a mailbox again", async () => {
  const { repo, mail, node, sources } = await setup();
  let resolve!: (value: RepoInfo) => void;
  invoke.mockReturnValueOnce(new Promise<RepoInfo>(r => { resolve = r; }));
  const pending = sources.selectRepo(node);
  sources.selectMail("personal");
  resolve(info("/wiki"));
  await pending;
  expect(repo.repoPath.value).toBe("/current");
  expect(mail.mailActive.value).toBe(true);
  expect([...mail.accountFilter.value!]).toEqual(["personal"]);
  expect(sources.selectedId.value).toBe("");
});

it("does not label a repository unavailable if loading a Git panel fails after validation", async () => {
  const { repo, mail, node, sources, toasts } = await setup();
  repo.onRepoOpened(async () => { throw new Error("Cannot load history"); });
  invoke.mockResolvedValueOnce(info("/wiki"));
  await sources.openRepoPath(node.path);
  expect(repo.repoPath.value).toBe("/wiki");
  expect(mail.mailActive.value).toBe(false);
  expect(sources.selectedId.value).toBe(node.id);
  expect(sources.unavailable.value.has(node.path)).toBe(false);
  expect(toasts.value[0].text).toContain("Cannot load history");
});

it("updates the stored path only after the replacement folder has been validated", async () => {
  const { repo, mail, node, sources } = await setup();
  invoke.mockRejectedValueOnce("missing").mockRejectedValueOnce("not a git repository");
  await sources.openRepoPath(node.path);
  open.mockResolvedValueOnce("/wrong");
  await sources.locateRepo(node);
  expect(node.path).toBe("/wiki");
  expect(repo.repoPath.value).toBe("/current");
  expect(mail.mailActive.value).toBe(true);
  invoke.mockResolvedValueOnce(info("/new/wiki"));
  open.mockResolvedValueOnce("/new/wiki");
  await sources.locateRepo(node);
  expect(node).toEqual({ id: "r1", name: "wiki", path: "/new/wiki", branch: "main" });
  expect(repo.repoPath.value).toBe("/new/wiki");
  expect(localStorage.getItem("gitstream:last-repo-path")).toBe("/new/wiki");
  expect(sources.unavailable.value.size).toBe(0);
});

it("restores the open Git view without reloading its panels on return from mail", async () => {
  const { repo, mail, node, sources } = await setup();
  node.path = "/current";
  let selectedCommit: string | null = "a123";
  repo.onRepoOpened(async () => { selectedCommit = null; });
  invoke.mockResolvedValueOnce(info("/current"));
  await sources.openRepoPath(node.path);
  expect(mail.mailActive.value).toBe(false);
  expect(node.branch).toBe("main");
  expect(selectedCommit).toBe("a123");
});

it("leaves the saved entry untouched when the picker is cancelled or another listed folder is chosen", async () => {
  const { node, sources, mail, toasts } = await setup();
  invoke.mockRejectedValueOnce("missing");
  await sources.openRepoPath(node.path);
  open.mockResolvedValueOnce(null).mockResolvedValueOnce("/other");
  await toasts.value[0].action!.run();
  expect(toasts.value).toHaveLength(0);
  await sources.locateRepo(node);
  expect(toasts.value[0].text).toContain("/other");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(mail.mailActive.value).toBe(true);
  expect(node.path).toBe("/wiki");
});

it("keeps mail open when a link in a message points to a missing repository", async () => {
  const { repo, mail, sources, toasts } = await setup();
  invoke.mockRejectedValueOnce("missing");
  expect(await sources.openRepoPath("/missing")).toBe(false);
  expect(mail.mailActive.value).toBe(true);
  expect(repo.repoPath.value).toBe("/current");
  expect(toasts.value[0].text).toContain("/missing");
  expect(toasts.value[0].action).toBeUndefined();
});

it.each(["/wiki", "/current"])("opens %s from mail with one click", async path => {
  const { repo, mail, node, sources } = await setup();
  node.path = path;
  invoke.mockResolvedValue(info(path));
  await sources.selectRepo(node);
  expect(mail.mailActive.value).toBe(false);
  expect(repo.repoPath.value).toBe(path);
  expect(sources.selectedId.value).toBe(node.id);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("switches repositories with one click and keeps the open view on a repeat click", async () => {
  const { repo, node, sources } = await setup();
  invoke.mockResolvedValueOnce(info("/other"));
  await sources.openRepoPath("/other");
  invoke.mockResolvedValueOnce(info("/wiki"));
  const opened = vi.fn();
  repo.onRepoOpened(opened);
  await sources.selectRepo(node);
  expect(repo.repoPath.value).toBe(node.path);
  expect(sources.selectedId.value).toBe(node.id);
  await sources.selectRepo(node);
  expect(opened).toHaveBeenCalledOnce();
});

it.each([null, "personal"])("opens the mail row %s on a single click from Git", async id => {
  const { repo, mail, node, sources } = await setup();
  invoke.mockResolvedValueOnce(info(node.path));
  await sources.openRepoPath(node.path);
  sources.selectMail(id);
  expect(mail.mailActive.value).toBe(true);
  expect(repo.repoPath.value).toBe(node.path);
  expect(sources.selectedId.value).toBe("");
  expect(mail.accountFilter.value).toEqual(id ? new Set([id]) : null);
});

it("keeps the active mailbox search on a repeat click and clears it on a switch", async () => {
  const { sources, mail } = await setup();
  sources.selectMail("work");
  expect(mail.query.value).toBe("release");
  sources.selectMail("personal");
  expect(mail.accountFilter.value).toEqual(new Set(["personal"]));
  expect(mail.query.value).toBe("");
});

it("ignores an old panel error after the user has returned to mail", async () => {
  const { repo, mail, node, sources, toasts } = await setup();
  let fail!: (e: Error) => void;
  const loading = new Promise<void>((_, reject) => { fail = reject; });
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  repo.onRepoOpened(() => { started(); return loading; });
  invoke.mockResolvedValueOnce(info("/wiki"));
  const pending = sources.openRepoPath(node.path);
  await ready;
  sources.selectMail("personal");
  fail(new Error("Cannot load history"));
  await pending;
  expect(mail.mailActive.value).toBe(true);
  expect(toasts.value).toHaveLength(0);
});

it.each([false, true])("returns to the main source after external removal (saved parent: %s)", async savedParent => {
  const { repo, node, nodes, sources } = await setup();
  const worktree = { id: "r3", name: "topic", path: "/wiki/.worktrees/topic", branch: "topic",
    worktreeParent: savedParent ? node.path : undefined };
  nodes.push(worktree);
  invoke.mockResolvedValueOnce(info(worktree.path));
  await sources.openRepoPath(worktree.path);
  invoke.mockResolvedValueOnce({ exists: false }).mockResolvedValueOnce([node.path]).mockResolvedValueOnce(info(node.path));
  await sources.recoverRemovedWorktree(worktree.path, entry => nodes.splice(nodes.findIndex(n => n.id === entry.id), 1), true);
  expect(nodes).not.toContain(worktree);
  expect(repo.repoPath.value).toBe(node.path);
  expect(sources.selectedId.value).toBe(node.id);
  expect(localStorage.getItem("gitstream:last-repo-path")).toBe(node.path);
});

it("keeps a still registered linked worktree when its path is unavailable", async () => {
  const { repo, node, nodes, sources } = await setup();
  const worktree = { id: "r3", name: "topic", path: "/external/topic", branch: "topic", worktreeParent: node.path };
  nodes.push(worktree);
  const remove = vi.fn();
  invoke.mockResolvedValueOnce({ exists: false }).mockResolvedValueOnce([node.path, worktree.path]);
  await sources.recoverRemovedWorktree(worktree.path, remove, true);
  expect(remove).not.toHaveBeenCalled();
  expect(repo.repoPath.value).toBe("/current");
});

it("prunes an inactive worktree without replacing the open mailbox", async () => {
  const { node, nodes, sources, mail } = await setup();
  const worktree = { id: "r3", name: "topic", path: "/external/topic", branch: "topic", worktreeParent: node.path };
  nodes.push(worktree);
  const remove = vi.fn();
  invoke.mockResolvedValueOnce({ exists: false }).mockResolvedValueOnce([node.path]);
  await sources.recoverRemovedWorktree(worktree.path, remove, false);
  expect(remove).toHaveBeenCalledWith(worktree);
  expect(mail.mailActive.value).toBe(true);
  expect(mail.query.value).toBe("release");
});

it("opens a linked worktree through its main source and recovers after restart", async () => {
  const { repo, node, nodes, sources } = await setup();
  const worktree = "/external/topic";
  invoke.mockResolvedValueOnce(info(node.path));
  await sources.selectRepo(node);
  invoke.mockResolvedValueOnce([node.path, worktree]).mockResolvedValueOnce(info(worktree));
  expect(await sources.openWorktreePath(worktree)).toBe(true);
  expect(repo.repoPath.value).toBe(worktree);
  expect(sources.selectedId.value).toBe(node.id);
  expect(nodes.map(source => source.path)).toEqual([node.path, "/other"]);

  vi.resetModules();
  const restoredRepo = (await import("./useRepo")).useRepo();
  const restoredSources = (await import("./useSourceSelection")).useSourceSelection(() => nodes);
  const remove = vi.fn();
  invoke.mockRejectedValueOnce("missing").mockResolvedValueOnce({ exists: false })
    .mockResolvedValueOnce([node.path]).mockResolvedValueOnce(info(node.path));
  await restoredRepo.restoreLastRepo((path, parent) =>
    restoredSources.recoverRemovedWorktree(path, remove, true, undefined, parent));
  expect(restoredRepo.repoPath.value).toBe(node.path);
  expect(remove).not.toHaveBeenCalled();
});

it("switches between a database, mail and the already-open repository in the shared tree", async () => {
  const { mail, node, sources, repo } = await setup();
  const { activeSql } = (await import("./useSqlSources")).useSqlSources();
  const database = {
    id: "db", type: "sql", name: "Local",
    profile: { id: "db", engine: "sqlite", path: "/data.sqlite", security: "off", readOnly: true, savedPassword: false },
  } as const;

  sources.selectSql(database);
  expect(activeSql.value).toBe(database);
  expect(mail.mailActive.value).toBe(false);
  expect(repo.repoPath.value).toBe("/current");

  sources.selectMail("work");
  expect(activeSql.value).toBeNull();
  expect(mail.query.value).toBe("release");

  sources.selectSql(database);
  node.path = "/current";
  await sources.selectRepo(node);
  expect(activeSql.value).toBeNull();
  expect(sources.selectedId.value).toBe(node.id);
  expect(invoke).toHaveBeenCalledTimes(1);
});
