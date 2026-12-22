import { describe, expect, it } from "vitest";
import type { CommitInfo } from "@/types";
import type { MailGitRef } from "@/types/mail";
import { findCommit, treeRepos } from "./mailGit";

const c = (oid: string, message: string, tag?: string) => ({ oid, message, refs: tag ? [{ name: tag, kind: "tag" }] : [] }) as unknown as CommitInfo;
const g = (over: Partial<MailGitRef>): MailGitRef => ({ slug: "a/b", host: "", pr: null, issue: null, sha: null, tag: null, url: null, ...over });
const log = [c("aaa1111", "Merge pull request #4120 from x"), c("bbb2222", "feat: limiter (#412)"), c("ccc3333", "release", "v2.0")];

describe("findCommit", () => {
  it("по SHA, тегу и номеру PR", () => {
    expect(findCommit(g({ sha: "bbb22" }), log)?.oid).toBe("bbb2222");
    expect(findCommit(g({ tag: "v2.0" }), log)?.oid).toBe("ccc3333");
    expect(findCommit(g({ pr: 412 }), log)?.oid).toBe("bbb2222");
    expect(findCommit(g({ issue: 41 }), log)).toBeNull();
    expect(findCommit(g({}), log)).toBeNull();
  });
  it("нет коммита с SHA — ищет по номеру", () => expect(findCommit(g({ sha: "fff", pr: 412 }), log)?.oid).toBe("bbb2222"));
  it("открывает только однозначный SHA независимо от регистра", () => {
    const commits = [c("abcd1234", "first"), c("abcd1235", "second")];
    expect(findCommit(g({ sha: "abcd123" }), commits)).toBeNull();
    expect(findCommit(g({ sha: "ABCD1235" }), commits)).toBe(commits[1]);
  });
});
it("репозитории из дерева любой глубины", () => {
  expect(treeRepos(JSON.stringify([{ type: "folder", name: "f", children: [{ type: "repo", name: "x", path: "/x" }, { type: "mail", name: "m" }] }]))).toEqual([{ name: "x", path: "/x" }]);
  expect(treeRepos("{")).toEqual([]);
  expect(treeRepos(null)).toEqual([]);
});
