import { expect, it } from "vitest";
import { treeRepos } from "./mailGit";

it("репозитории из дерева любой глубины", () => {
  expect(treeRepos(JSON.stringify([{ type: "folder", name: "f", children: [{ type: "repo", name: "x", path: "/x" }, { type: "mail", name: "m" }] }]))).toEqual([{ name: "x", path: "/x" }]);
  expect(treeRepos("{")).toEqual([]);
  expect(treeRepos(null)).toEqual([]);
});
