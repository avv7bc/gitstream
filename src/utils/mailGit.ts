interface TreeNode { type: string; name: string; path?: string; children?: TreeNode[] }
/** Репозитории из дерева панели Repositories. */
export function treeRepos(raw: string | null): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  const walk = (l: TreeNode[]) => l.forEach((n) => { if (n.type === "repo" && n.path) out.push({ name: n.name, path: n.path }); if (n.children) walk(n.children); });
  try { walk(JSON.parse(raw ?? "[]")); } catch { /* битое дерево */ }
  return out;
}
