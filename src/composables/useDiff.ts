import { ref } from "vue";
import { invoke } from "@/composables/useProgress";
import type { FileDiff } from "@/types";
import { useRepo } from "@/composables/useRepo";

const currentDiff = ref<FileDiff | null>(null);
// Контекст текущего диффа — определяет, какие операции с хунками доступны.
const diffContext = ref<"unstaged" | "staged" | "commit" | null>(null);

// Параметры последнего вызова, чтобы перезагрузить дифф после stage/unstage хунка.
let lastFile: { path: string; staged: boolean } | null = null;
let lastCommit: { oid: string; filePath?: string } | null = null;

// Защита от гонки: при быстрой смене файла/коммита применяем только
// самый свежий ответ, иначе показывается дифф не того файла (мигание).
let diffSeq = 0;

export function useDiff() {
  const { repoPath } = useRepo();

  async function diffFile(path: string, staged: boolean) {
    const repo = repoPath.value;
    if (!repo) return;
    if (lastFile?.path !== path || lastFile.staged !== staged) currentDiff.value = null;
    lastFile = { path, staged };
    lastCommit = null;
    diffContext.value = staged ? "staged" : "unstaged";
    const seq = ++diffSeq;
    const data = await invoke<FileDiff>("get_diff_file", {
      repoPath: repo,
      file: path,
      staged,
    });
    if (seq !== diffSeq || repoPath.value !== repo) return;
    currentDiff.value = data;
  }

  async function diffCommit(oid: string, filePath?: string) {
    const repo = repoPath.value;
    if (!repo) return;
    lastCommit = { oid, filePath };
    lastFile = null;
    diffContext.value = "commit";
    const seq = ++diffSeq;
    if (!filePath) {
      currentDiff.value = null;
      return;
    }
    // Грузим дифф только выбранного файла, а не всего коммита: повторная
    // выборка диффа целого коммита на каждый клик заметно тормозила навигацию.
    // Пайспек `-- <file>` ограничивает вывод одним файлом, поэтому
    // переименование git показывает как добавление с полным содержимым —
    // панель не остаётся пустой на rename-файле.
    const diff = await invoke<FileDiff>("get_diff_commit_file", {
      repoPath: repo,
      oid,
      file: filePath,
    });
    if (seq !== diffSeq || repoPath.value !== repo) return;
    currentDiff.value = diff;
  }

  // Повторяет последний дифф (после изменения индекса/рабочего дерева).
  async function reloadDiff() {
    if (lastFile) {
      await diffFile(lastFile.path, lastFile.staged);
    } else if (lastCommit) {
      await diffCommit(lastCommit.oid, lastCommit.filePath);
    }
  }

  function clearDiff() {
    ++diffSeq;
    currentDiff.value = null;
    diffContext.value = null;
    lastFile = null;
    lastCommit = null;
  }

  return { currentDiff, diffContext, diffFile, diffCommit, reloadDiff, clearDiff };
}
