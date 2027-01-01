import { ref, watch } from "vue";
import { invoke, type InvokeOptions } from "@/composables/useProgress";
import type { CommitFile, FileStatus, LineOp, LineHunkSelection } from "@/types";
import { useRepo } from "@/composables/useRepo";
import { useDiff } from "@/composables/useDiff";
import { useLog } from "@/composables/useLog";
import { useIndexActivity } from "./useIndexActivity";
import { useSettings } from "@/composables/useSettings";

const files = ref<FileStatus[]>([]);
// Все отслеживаемые файлы рабочей копии — заполняется только при "Show all files".
const allPaths = ref<string[]>([]);
const selectedFile = ref<string | null>(null);
// Множественное выделение в FileList (Shift/Ctrl). Общий стейт, чтобы
// диалоги Commit/Discard могли показывать именно выбранные файлы.
const selectedPaths = ref<string[]>([]);
// Файлы выбранного коммита (с +/−). Загружает FileList; CommitDetails берёт
// отсюда сводку для заголовка. commitFilesOid — коммит, к которому относится
// список (пока новый грузится, там ещё старый — по oid это видно).
const commitFiles = ref<CommitFile[]>([]);
const commitFilesOid = ref<string | null>(null);

// Защита от гонки перекрывающихся refresh: применяем только самый свежий ответ.
let refreshSeq = 0;

const { repoPath } = useRepo();

watch(repoPath, () => {
  ++refreshSeq;
  files.value = [];
  allPaths.value = [];
  selectedFile.value = null;
  selectedPaths.value = [];
  commitFiles.value = [];
  commitFilesOid.value = null;
}, { flush: "sync" });

export function useFiles() {
  const { runIndexOperation } = useIndexActivity();

  async function refresh(options?: InvokeOptions) {
    const repo = repoPath.value;
    const seq = ++refreshSeq;
    if (!repo) {
      files.value = [];
      allPaths.value = [];
      selectedFile.value = null;
      selectedPaths.value = [];
      return;
    }
    const { filesShowAll } = useSettings();
    const data = await invoke<FileStatus[]>("get_status", { repoPath: repo }, options);
    // Более новый refresh уже стартовал — отбрасываем устаревший ответ.
    if (seq !== refreshSeq || repoPath.value !== repo) return;
    const changed = files.value.length !== data.length || data.some((row, i) => {
      const current = files.value[i];
      return row.path !== current.path || row.state !== current.state || row.staged !== current.staged
        || row.original_path !== current.original_path || row.worktree_state !== current.worktree_state;
    });
    if (changed) files.value = data;
    // Полный список файлов нужен только для "Show all files" (вся структура
    // рабочей копии). Без него дерево показывает только папки с изменениями.
    if (filesShowAll.value) {
      const all = await invoke<string[]>("list_all_files", { repoPath: repo }, options);
      if (seq !== refreshSeq || repoPath.value !== repo) return;
      allPaths.value = all;
    } else {
      allPaths.value = [];
    }
    // В режиме рабочего дерева: если выбранный файл больше не имеет изменений
    // (например, после переключения ветки), сбрасываем устаревший дифф.
    const { selectedCommit } = useLog();
    const isWorktree = !selectedCommit.value || selectedCommit.value === "__worktree__";
    if (isWorktree && selectedFile.value && !data.some((f) => f.path === selectedFile.value)) {
      const { clearDiff } = useDiff();
      selectedFile.value = null;
      clearDiff();
    }
    return changed;
  }

  // После изменения индекса/рабочего дерева: обновить список файлов и
  // синхронизировать дифф выбранного файла с его новым staged-состоянием.
  async function refreshAfterMutation(repo: string) {
    if (repoPath.value !== repo) return;
    await refresh();
    const { diffFile, diffContext, clearDiff } = useDiff();
    const { selectedCommit } = useLog();
    const path = selectedFile.value;
    if (repoPath.value !== repo || !path ||
        (selectedCommit.value && selectedCommit.value !== "__worktree__")) return;
    const sides = files.value.filter(row => row.path === path);
    if (!sides.length) {
      clearDiff();
      return;
    }
    const hasStaged = sides.some(row => row.staged === "staged" || row.staged === "partial");
    const hasUnstaged = sides.some(row => row.staged === "unstaged" || row.staged === "partial");
    const staged = hasStaged && (!hasUnstaged || diffContext.value === "staged");
    await diffFile(path, staged);
  }

  async function mutate(command: string, args: Record<string, unknown>) {
    const repo = repoPath.value;
    if (!repo) return;
    await runIndexOperation(repo, async () => {
      await invoke(command, { ...args, repoPath: repo });
      await refreshAfterMutation(repo);
    });
  }

  const stageFiles = (paths: string[]) => mutate("stage_files", { files: paths });
  function unstageFiles(paths: string[]) {
    const targets = new Set(paths);
    for (const file of files.value) {
      if (file.state === "renamed" && file.original_path && targets.has(file.path)) {
        targets.add(file.original_path);
      }
    }
    return mutate("unstage_files", { files: [...targets] });
  }
  const discardFiles = (paths: string[]) => mutate("discard_files", { files: paths });
  const removeFiles = (paths: string[]) => mutate("remove_files", { files: paths });
  const deleteFiles = (paths: string[]) => mutate("delete_files", { files: paths });
  const stageHunk = (patch: string) => mutate("stage_hunk", { patch });
  const unstageHunk = (patch: string) => mutate("unstage_hunk", { patch });
  const discardHunk = (patch: string) => mutate("discard_hunk", { patch });

  async function applyLines(op: LineOp, fileHeader: string, hunks: LineHunkSelection[]) {
    if (hunks.length) await mutate("apply_lines", { op, fileHeader, hunks });
  }

  return {
    files,
    allPaths,
    commitFiles,
    commitFilesOid,
    selectedFile,
    selectedPaths,
    refresh,
    stageFiles,
    unstageFiles,
    discardFiles,
    removeFiles,
    deleteFiles,
    stageHunk,
    unstageHunk,
    discardHunk,
    applyLines,
  };
}
