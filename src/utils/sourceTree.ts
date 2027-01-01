export interface RepoNode {
  id: string;
  type: "repo";
  name: string;
  path: string;
  branch: string;
  hasChanges: boolean;
  worktreeParent?: string;
}

export interface FolderNode {
  id: string;
  type: "folder";
  name: string;
  children: TreeNode[];
  expanded: boolean;
}

interface MailNode {
  id: string;
  type: "mail";
  account: string;
  name: string;
}

export type SqlEngine = "postgres" | "clickhouse" | "sqlite";

export interface SqlProfile {
  id: string;
  engine: SqlEngine;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  path?: string;
  createIfMissing?: boolean;
  security: "off" | "tls";
  readOnly: boolean;
  savedPassword: boolean;
  ssh?: {
    host: string;
    port: number;
    user: string;
    auth: "agent" | "key" | "password";
    keyPath?: string;
    forwardOnly?: boolean;
  };
}

export interface SqlNode {
  id: string;
  type: "sql";
  name: string;
  profile: SqlProfile;
}

export type TreeNode = RepoNode | FolderNode | MailNode | SqlNode;

export function loadSources(raw: string | null): TreeNode[] {
  function read(nodes: TreeNode[]): TreeNode[] {
    return nodes.filter(n => n.type === "folder" || n.type === "repo" || (n.type === "mail" && !!n.account)
      || (n.type === "sql" && n.profile?.id === n.id && ["postgres", "clickhouse", "sqlite"].includes(n.profile.engine)))
      .map(n => {
        if (n.type === "folder") return { ...n, children: read(n.children) };
        if (n.type === "sql" && n.profile.engine === "sqlite") n.profile.readOnly = false;
        return n;
      });
  }
  return raw ? read(JSON.parse(raw)) : [];
}

export function removeLinkedWorktreeSources(tree: TreeNode[]) {
  const removed: Array<RepoNode & { worktreeParent: string }> = [];
  function walk(nodes: TreeNode[]) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (node.type === "folder") walk(node.children);
      else if (node.type === "repo" && node.worktreeParent && node.worktreeParent !== node.path) {
        removed.push({ ...node, worktreeParent: node.worktreeParent });
        nodes.splice(i, 1);
      }
    }
  }
  walk(tree);
  return removed;
}

// В дереве остаются только ссылки на ящики. Источник истины — успешная загрузка
// списка учёток. Повторные синхронизации не меняют порядок и раскрытие групп.
export function reconcileMail(
  tree: TreeNode[],
  accounts: { id: string; name: string }[],
  placement?: { account: string; folder: string } | null,
) {
  const missing = new Map(accounts.map(a => [a.id, a]));
  let target: FolderNode | undefined;
  function walk(nodes: TreeNode[]) {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.type === "folder") {
        if (n.id === placement?.folder) target = n;
        walk(n.children);
      } else if (n.type === "mail") {
        const a = missing.get(n.account);
        // Во время подключения фоновая синхронизация может увидеть ящик
        // раньше, чем мастер передаст его целевую группу.
        if (!a || n.account === placement?.account) nodes.splice(i--, 1);
        else {
          n.name = a.name;
          missing.delete(a.id);
        }
      }
    }
  }
  walk(tree);
  for (const a of missing.values()) {
    const folder = a.id === placement?.account ? target : undefined;
    if (folder) folder.expanded = true;
    const nodes = folder?.children ?? tree;
    nodes.push({ type: "mail", id: `mail-${a.id}`, account: a.id, name: a.name });
  }
}
