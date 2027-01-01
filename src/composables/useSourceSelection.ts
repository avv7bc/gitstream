import { computed, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import type { RepoPathCheck } from "@/types";
import type { SqlNode } from "@/utils/sourceTree";
import { useSqlSources } from "./useSqlSources";
import { useI18n } from "./useI18n";
import { useMail } from "./useMail";
import { invoke } from "./useProgress";
import { useRepo } from "./useRepo";
import { useRepoTabs } from "./useRepoTabs";
import { dismissToast, showToast } from "./useToast";

interface RepoNode {
  id: string;
  path: string;
  branch: string;
  worktreeParent?: string;
}

function pathKey(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "").replace(/\/+$/, "");
  return /^[a-z]:|^\/\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function useSourceSelection(repositories: () => RepoNode[]) {
  const { repoPath, worktreeParentPath, openRepo, cancelPendingOpen, captureIdleSelection, closeRepo } = useRepo();
  const { mailActive, selectMailSource } = useMail();
  const { activeSql } = useSqlSources();
  const { i18n } = useI18n();
  const { closeTab } = useRepoTabs();
  const selectedId = ref("");
  const activeSource = computed(() => repositories().find(node => node.path === repoPath.value)
    ?? repositories().find(node => worktreeParentPath.value && pathKey(node.path) === pathKey(worktreeParentPath.value)));
  const unavailable = ref(new Set<string>());
  let errorToast: number | undefined;

  function clearError() {
    if (errorToast !== undefined) dismissToast(errorToast);
    errorToast = undefined;
  }

  function selectMail(id: string | null) {
    cancelPendingOpen();
    clearError();
    selectedId.value = "";
    activeSql.value = null;
    selectMailSource(id);
  }

  function selectSql(node: SqlNode) {
    cancelPendingOpen();
    clearError();
    selectedId.value = node.id;
    activeSql.value = node;
    mailActive.value = false;
  }

  async function locateRepo(node: RepoNode) {
    const original = node.path;
    if (!repositories().includes(node)) return;
    clearError();
    let path: string | null;
    try {
      path = await open({ directory: true, multiple: false, title: i18n.value.repos.locate });
    } catch (e) {
      errorToast = showToast({ kind: "error", title: i18n.value.repos.pickerFailed, text: String(e) });
      return;
    }
    if (!path || node.path !== original || !repositories().includes(node)) return;
    if (repositories().some(r => r.id !== node.id && r.path === path)) {
      errorToast = showToast({ kind: "error", title: i18n.value.repos.duplicate, text: path });
      return;
    }
    await openRepoPath(path, node);
  }

  function selectRepo(node: RepoNode) {
    if (!mailActive.value && repoPath.value === node.path && !unavailable.value.has(node.path)) {
      cancelPendingOpen();
      clearError();
      selectedId.value = node.id;
      activeSql.value = null;
      return;
    }
    return openRepoPath(node.path, node);
  }

  async function openWorktreePath(path: string) {
    const current = repoPath.value;
    if (!current) return false;
    const canSwitch = captureIdleSelection();
    const [main] = await invoke<string[]>("get_worktree_paths", { repoPath: current });
    if (!canSwitch()) return false;
    const parent = main && pathKey(main) !== pathKey(path) ? main : null;
    return openRepoPath(path, undefined, parent);
  }

  async function openRepoPath(path: string, node = repositories().find(r => r.path === path), parent?: string | null) {
    clearError();
    let validated = false;
    try {
      return await openRepo(path, {
        reuseCurrent: mailActive.value || !!activeSql.value,
        worktreeParent: parent,
        onValidated(info) {
          validated = true;
          if (node) {
            unavailable.value.delete(node.path);
            if (node.path !== path) delete node.worktreeParent;
            node.path = path;
            node.branch = info.current_branch;
          }
          selectedId.value = node?.id ?? activeSource.value?.id ?? "";
          mailActive.value = false;
          activeSql.value = null;
        },
      });
    } catch (e) {
      // Ошибка загрузки истории после проверки пути не означает потерю репозитория.
      if (!validated && path === node?.path) {
        unavailable.value.add(path);
        if (mailActive.value && selectedId.value === node.id) selectedId.value = "";
      }
      const labels = i18n.value.repos;
      const reason = e instanceof Error ? e.message : String(e);
      errorToast = showToast({
        kind: "error",
        title: validated ? labels.loadFailed : labels.unavailable,
        text: reason.includes(path) ? reason : `${path}\n${reason}`,
        action: validated || !node ? undefined : { label: labels.locate, run: () => locateRepo(node) },
        timeout: 12000,
      });
      return false;
    }
  }

  function worktreeParent(node: RepoNode) {
    if (node.worktreeParent) return node.worktreeParent;
    // Orca добавляла вложенные worktree до сохранения связи с основным источником.
    const key = pathKey(node.path);
    const separator = key.lastIndexOf("/.worktrees/");
    return separator > 0
      ? repositories().find(repo => pathKey(repo.path) === key.slice(0, separator))?.path
      : undefined;
  }

  async function recoverRemovedWorktree(
    path: string,
    remove: (node: RepoNode) => void,
    switchSource: boolean,
    canSwitch = captureIdleSelection(),
    restoredParent?: string | null,
  ) {
    const node = repositories().find(repo => repo.path === path);
    const parent = restoredParent ?? (repoPath.value === path ? worktreeParentPath.value : null)
      ?? (node && worktreeParent(node));
    if (!parent) return;
    try {
      const { exists } = await invoke<RepoPathCheck>("check_repo_path", { path }, { silent: true });
      if (exists) return;
      const paths = await invoke<string[]>("get_worktree_paths", { repoPath: parent }, { silent: true });
      if (paths.some(registered => pathKey(registered) === pathKey(path))) return;
    } catch { return; }
    if (node && (node.path !== path || !repositories().includes(node))) return;
    const active = repoPath.value === path;
    if (active && (!switchSource || !canSwitch())) return;
    const openParent = switchSource && canSwitch() && !mailActive.value && !activeSql.value && (active || !repoPath.value);
    if (node) {
      remove(node);
      unavailable.value.delete(path);
      if (selectedId.value === node.id) selectedId.value = "";
    }
    closeTab(path);
    if (active) closeRepo();
    if (openParent) await openRepoPath(parent);
  }

  return { activeSource, selectedId, unavailable, selectRepo, openRepoPath, openWorktreePath, locateRepo, selectMail, selectSql, recoverRemovedWorktree };
}
