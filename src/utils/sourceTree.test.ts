import { expect, it } from "vitest";
import { loadSources, reconcileMail, sourceCount, type FolderNode } from "./sourceTree";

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
  expect(sourceCount(restored[0] as FolderNode)).toBe(2);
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
  expect(sourceCount(root)).toBe(2);
  expect(nested.children[1].name).toBe("New");
  reconcileMail([root], []);
  expect(nested.children).toEqual(folder().children);
});
