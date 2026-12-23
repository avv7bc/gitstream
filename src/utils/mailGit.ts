// Связь писем с репозиториями: какой коммит показать для PR, тега или SHA из письма.
import type { CommitInfo } from "@/types";
import type { MailGitRef } from "@/types/mail";

export function findCommit(g: MailGitRef, commits: CommitInfo[]): CommitInfo | null {
  if (g.sha) {
    const sha = g.sha.toLowerCase();
    const matches = commits.filter((x) => x.oid.startsWith(sha));
    if (matches.length === 1) return matches[0];
  }
  if (g.tag) {
    const c = commits.find((x) => x.refs.some((r) => r.kind === "tag" && r.name === g.tag));
    if (c) return c;
  }
  // Номер PR/issue GitHub и люди пишут в сообщении коммита: «(#412)», «fixes #318».
  const n = g.pr ?? g.issue;
  if (n) return commits.find((x) => new RegExp(`(^|[^\\w&])[#!]${n}(?!\\d)`).test(x.message)) ?? null;
  return null;
}
/** Письмо указывает на конкретный коммит — значит, его отсутствие стоит объяснить. */
export const pointsAtCommit = (g: MailGitRef) => !!(g.sha || g.tag);

interface TreeNode { type: string; name: string; path?: string; children?: TreeNode[] }
/** Репозитории из дерева панели Repositories. */
export function treeRepos(raw: string | null): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  const walk = (l: TreeNode[]) => l.forEach((n) => { if (n.type === "repo" && n.path) out.push({ name: n.name, path: n.path }); if (n.children) walk(n.children); });
  try { walk(JSON.parse(raw ?? "[]")); } catch { /* битое дерево */ }
  return out;
}
