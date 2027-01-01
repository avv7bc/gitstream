import { ref } from "vue";
import { invoke } from "@/composables/useProgress";
import type { RepoInfo } from "@/types";

const LAST_REPO_KEY = "gitstream:last-repo-path";
const LAST_WORKTREE_PARENT_KEY = "gitstream:last-worktree-parent";

const repoPath = ref<string | null>(null);
const worktreeParentPath = ref<string | null>(null);
const repoInfo = ref<RepoInfo | null>(null);
const onOpenCallbacks: Array<(isCurrent: () => boolean) => Promise<void>> = [];
const onLeaveCallbacks: Array<(path: string) => void> = [];
let openSeq = 0;
let infoSeq = 0;
let validating = false;

interface OpenOptions {
  reuseCurrent?: boolean;
  worktreeParent?: string | null;
  onValidated?: (info: RepoInfo) => void;
}

export function useRepo() {
  function cancelPendingOpen() {
    ++openSeq;
    validating = false;
  }

  function captureIdleSelection() {
    const seq = openSeq;
    const idle = !validating;
    return () => idle && seq === openSeq;
  }

  // false: запрос устарел (смена источника или закрытие). Вызывающий не
  // должен продолжать операции, рассчитанные на эту сессию репозитория.
  async function openRepo(path: string, options: OpenOptions = {}): Promise<boolean> {
    const seq = ++openSeq;
    const isCurrent = () => seq === openSeq;
    let info: RepoInfo;
    validating = true;
    try {
      info = await invoke<RepoInfo>("get_repo_info", { repoPath: path });
    } catch (e) {
      if (!isCurrent()) return false;
      // Удалённый сохранённый путь не восстанавливаем при каждом запуске.
      // Ошибка загрузки панелей после успешного открытия сюда не попадает.
      if (localStorage.getItem(LAST_REPO_KEY) === path && repoPath.value !== path) {
        localStorage.removeItem(LAST_REPO_KEY);
        localStorage.removeItem(LAST_WORKTREE_PARENT_KEY);
      }
      throw e;
    } finally {
      if (isCurrent()) validating = false;
    }
    if (!isCurrent()) return false;
    // Публикуем путь и сведения только после успешной проверки. Поздние
    // refreshInfo предыдущей сессии больше не могут перезаписать сведения.
    const reuse = options.reuseCurrent && repoPath.value === path;
    if (repoPath.value && repoPath.value !== path) {
      for (const cb of onLeaveCallbacks) cb(repoPath.value);
    }
    ++infoSeq;
    if (options.worktreeParent !== undefined || !reuse) {
      worktreeParentPath.value = options.worktreeParent ?? null;
    }
    repoPath.value = path;
    repoInfo.value = info;
    localStorage.setItem(LAST_REPO_KEY, path);
    if (worktreeParentPath.value) localStorage.setItem(LAST_WORKTREE_PARENT_KEY, worktreeParentPath.value);
    else localStorage.removeItem(LAST_WORKTREE_PARENT_KEY);
    options.onValidated?.(info);
    // При возврате из почты сохраняем состояние панелей уже открытого репозитория.
    if (reuse) return true;
    for (const cb of onOpenCallbacks) {
      if (!isCurrent()) return false;
      try {
        await cb(isCurrent);
      } catch (e) {
        if (!isCurrent()) return false;
        throw e;
      }
    }
    return isCurrent();
  }

  function rememberLastWorktreeParent(path: string, parent: string) {
    if (localStorage.getItem(LAST_REPO_KEY) === path) localStorage.setItem(LAST_WORKTREE_PARENT_KEY, parent);
  }

  async function restoreLastRepo(onUnavailable?: (path: string, parent: string | null) => Promise<void>) {
    const last = localStorage.getItem(LAST_REPO_KEY);
    if (last) {
      const seq = openSeq + 1;
      const parent = localStorage.getItem(LAST_WORKTREE_PARENT_KEY);
      try {
        await openRepo(last, { worktreeParent: parent });
      } catch {
        if (seq === openSeq && repoPath.value !== last) await onUnavailable?.(last, parent);
      }
    }
  }

  function closeRepo() {
    cancelPendingOpen();
    if (repoPath.value) for (const cb of onLeaveCallbacks) cb(repoPath.value);
    ++infoSeq;
    repoPath.value = null;
    worktreeParentPath.value = null;
    repoInfo.value = null;
    localStorage.removeItem(LAST_REPO_KEY);
    localStorage.removeItem(LAST_WORKTREE_PARENT_KEY);
  }

  async function refreshInfo() {
    const path = repoPath.value;
    if (!path) return;
    const seq = ++infoSeq;
    const info = await invoke<RepoInfo>("get_repo_info", { repoPath: path });
    if (seq !== infoSeq || repoPath.value !== path) return;
    repoInfo.value = info;
  }

  function onRepoOpened(cb: (isCurrent: () => boolean) => Promise<void>) {
    if (!onOpenCallbacks.includes(cb)) {
      onOpenCallbacks.push(cb);
    }
    return () => {
      const index = onOpenCallbacks.indexOf(cb);
      if (index >= 0) onOpenCallbacks.splice(index, 1);
    };
  }

  function onRepoLeaving(cb: (path: string) => void) {
    onLeaveCallbacks.push(cb);
    return () => {
      const index = onLeaveCallbacks.indexOf(cb);
      if (index >= 0) onLeaveCallbacks.splice(index, 1);
    };
  }

  return { repoPath, repoInfo, worktreeParentPath, onRepoLeaving, rememberLastWorktreeParent, openRepo, cancelPendingOpen, captureIdleSelection, closeRepo, refreshInfo, onRepoOpened, restoreLastRepo };
}
