import { expect, it } from "vitest";
import { loadSources, reconcileMail, removeLinkedWorktreeSources, type FolderNode } from "./sourceTree";

const work = { id: "work", name: "Team" };
const home = { id: "home", name: "Personal" };
const folder = (): FolderNode => ({ id: "f1", type: "folder", name: "Projects", expanded: false, children: [
  { type: "repo", id: "r1", name: "client", path: "/client", branch: "main", hasChanges: false },
] });

it("migrates existing mailboxes to root once and preserves mixed ordering after restart", () => {
  const tree = loadSources(JSON.stringify([folder()]));
  reconcileMail(tree, [work, home]);
  expect(tree.map(n => n.id)).toEqual(["f1", "mail-work", "mail-home"]);
  (tree[0] as FolderNode).children.unshift(tree.splice(1, 1)[0]);
  const restored = loadSources(JSON.stringify(tree));
  reconcileMail(restored, [home, work]);
  expect(restored).toEqual(tree);
});

it("adds to a nested group and reconciles renamed, duplicate and removed mailboxes", () => {
  const nested = folder();
  const root = { ...folder(), id: "f0", children: [nested] };
  reconcileMail([root], [work]);
  reconcileMail([root], [work], { account: work.id, folder: nested.id });
  expect(nested.expanded).toBe(true);
  expect(nested.children[1]).toMatchObject({ account: work.id, name: work.name });
  nested.children.push({ ...nested.children[1] });
  reconcileMail([root], [{ ...work, name: "New" }]);
  expect(nested.children).toHaveLength(2);
  expect(nested.children[1].name).toBe("New");
  reconcileMail([root], []);
  expect(nested.children).toEqual(folder().children);
});

it("removes old automatic worktree sources and preserves explicit sources", () => {
  const group = folder();
  const linked = { type: "repo" as const, id: "r2", name: "topic", path: "/external/topic",
    branch: "topic", hasChanges: false, worktreeParent: "/client" };
  const explicit = { ...linked, id: "r3", path: "/explicit", worktreeParent: undefined };
  const main = { ...linked, id: "r4", path: "/main", worktreeParent: "/main" };
  group.children.push(linked, explicit, main);
  const tree = loadSources(JSON.stringify([group]));
  expect(removeLinkedWorktreeSources(tree)).toEqual([linked]);
  expect(tree).toEqual([{ ...group, children: [group.children[0], explicit, main] }]);
});
