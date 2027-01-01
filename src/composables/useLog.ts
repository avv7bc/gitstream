import { computed, ref, watch } from "vue";
import { invoke, logError, type InvokeOptions } from "@/composables/useProgress";
import type { CommitInfo } from "@/types";
import { useRepo } from "@/composables/useRepo";

const PAGE_SIZE = 500;

const commits = ref<CommitInfo[]>([]);
const selectedCommit = ref<string | null>(null);
const hasMore = ref(true);
const isLoadingMore = ref(false);

// Защита от гонки перекрывающихся refresh: применяем только самый свежий ответ.
// loadMore тоже использует этот счётчик, чтобы откатывающийся refresh не
// перезаписался устаревшим ответом догрузки.
let refreshSeq = 0;

interface HistoryResults {
  commits: CommitInfo[];
  next_offset: number | null;
  exact: boolean;
  ambiguous: boolean;
}

const { repoPath } = useRepo();
const historyQuery = ref("");
const historyResults = ref<CommitInfo[]>([]);
const historyOffset = ref<number | null>(null);
const historyPending = ref(false);
const historyError = ref("");
const historyAmbiguous = ref(false);
const historyActive = computed(() => !!historyQuery.value.trim());
const searchedSelection = ref<CommitInfo | null>(null);
const selectedCommitInfo = computed(() => commits.value.find(row => row.oid === selectedCommit.value)
  ?? (searchedSelection.value?.oid === selectedCommit.value ? searchedSelection.value : null));

let requestId = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let selectOnResult = false;

function nextRequestId() {
  requestId = Math.max(Date.now() * 1000, requestId + 1);
  return requestId;
}

function stopSearch() {
  clearTimeout(searchTimer);
  searchTimer = undefined;
  const id = nextRequestId();
  if (historyPending.value) {
    void invoke("search_history", { requestId: id, query: "", offset: 0 }, { silent: true })
      .catch(error => logError(String(error)));
  }
  historyPending.value = false;
}

watch(selectedCommit, oid => {
  searchedSelection.value = historyResults.value.find(row => row.oid === oid) ?? null;
}, { flush: "sync" });

function clearSearch() {
  stopSearch();
  historyQuery.value = "";
  historyResults.value = [];
  searchedSelection.value = null;
  historyOffset.value = null;
  historyError.value = "";
  historyAmbiguous.value = false;
  selectOnResult = false;
  if (selectedCommit.value !== "__worktree__" && !commits.value.some(row => row.oid === selectedCommit.value)) {
    selectedCommit.value = commits.value[0]?.oid ?? null;
  }
}

async function runSearch(id: number, offset: number) {
  const path = repoPath.value;
  if (!path) return;
  const query = historyQuery.value.trim();
  historyPending.value = true;
  try {
    const result = await invoke<HistoryResults>("search_history", {
      repoPath: path, requestId: id, query, offset,
    }, { silent: true });
    if (id !== requestId || repoPath.value !== path) return;
    const seen = new Set(historyResults.value.map(row => row.oid));
    historyResults.value = [...historyResults.value, ...result.commits.filter(row => !seen.has(row.oid))];
    historyOffset.value = result.next_offset;
    historyAmbiguous.value = result.ambiguous;
    if (offset === 0 && (result.exact || selectOnResult) && result.commits[0]) {
      searchedSelection.value = result.commits[0];
      selectedCommit.value = result.commits[0].oid;
    }
  } catch (error) {
    if (id !== requestId || repoPath.value !== path) return;
    historyError.value = String(error);
    logError(historyError.value);
  } finally {
    if (id === requestId) {
      historyPending.value = false;
      selectOnResult = false;
    }
  }
}

function setHistoryQuery(value: string) {
  if (!value.trim()) {
    clearSearch();
    return;
  }
  const changed = value.trim() !== historyQuery.value.trim();
  historyQuery.value = value;
  if (!changed || !repoPath.value) return;
  stopSearch();
  historyResults.value = [];
  historyOffset.value = null;
  historyError.value = "";
  historyAmbiguous.value = false;
  selectOnResult = false;
  historyPending.value = true;
  const id = nextRequestId();
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    void runSearch(id, 0);
  }, 180);
}

function openHistoryResult() {
  if (!historyActive.value) return;
  if (searchTimer !== undefined && historyPending.value) {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    selectOnResult = true;
    void runSearch(requestId, 0);
  } else if (historyPending.value && !historyResults.value.length) {
    selectOnResult = true;
  } else if (historyError.value && !historyResults.value.length) {
    historyError.value = "";
    selectOnResult = true;
    void runSearch(nextRequestId(), 0);
  } else if (historyResults.value[0]) {
    const row = historyResults.value[0];
    searchedSelection.value = row;
    selectedCommit.value = row.oid;
  }
}

function loadMoreHistoryResults() {
  if (historyPending.value || historyOffset.value === null) return;
  historyError.value = "";
  void runSearch(nextRequestId(), historyOffset.value);
}

function revealCommit(oid: string) {
  if (commits.value.some(row => row.oid === oid)) {
    clearSearch();
    selectedCommit.value = oid;
  } else {
    setHistoryQuery(oid);
    openHistoryResult();
  }
}

watch(repoPath, () => {
  ++refreshSeq;
  commits.value = [];
  selectedCommit.value = null;
  hasMore.value = true;
  clearSearch();
}, { flush: "sync" });

export function useLog() {
  async function refresh(options?: InvokeOptions) {
    if (!repoPath.value) {
      commits.value = [];
      selectedCommit.value = null;
      hasMore.value = true;
      return;
    }
    const seq = ++refreshSeq;
    // Сохраняем уже загруженный объём, чтобы прокрутка пользователя
    // не «обрезалась» после очередной мутации/refresh.
    const target = Math.max(commits.value.length, PAGE_SIZE);
    const data = await invoke<CommitInfo[]>("get_log", {
      repoPath: repoPath.value,
      limit: target,
    }, options);
    // Более новый refresh уже стартовал — отбрасываем устаревший ответ.
    if (seq !== refreshSeq) return;
    commits.value = data;
    hasMore.value = data.length >= target;
    // Выделение указывает на коммит, которого больше нет в свежем логе
    // (смена репозитория, reset/rebase/удаление ветки) — сбрасываем его,
    // иначе панель Files показывает файлы чужого/исчезнувшего коммита.
    if (
      selectedCommit.value &&
      selectedCommit.value !== "__worktree__" &&
      !data.some((c) => c.oid === selectedCommit.value) &&
      searchedSelection.value?.oid !== selectedCommit.value
    ) {
      selectedCommit.value = null;
    }
    // При первом открытии / смене репозитория выбираем HEAD (первую строку).
    if (!selectedCommit.value && data.length > 0) {
      selectedCommit.value = data[0].oid;
    }
  }

  async function loadMore() {
    if (!repoPath.value || isLoadingMore.value || !hasMore.value) return;
    if (commits.value.length === 0) return;
    isLoadingMore.value = true;
    const seq = refreshSeq;
    const target = commits.value.length + PAGE_SIZE;
    try {
      const data = await invoke<CommitInfo[]>("get_log", {
        repoPath: repoPath.value,
        limit: target,
      });
      // Параллельный refresh уже применил свой результат — не затираем его.
      if (seq !== refreshSeq) return;
      // Бэк не вернул новых строк → история исчерпана.
      if (data.length <= commits.value.length) {
        hasMore.value = false;
        return;
      }
      commits.value = data;
      hasMore.value = data.length >= target;
    } finally {
      isLoadingMore.value = false;
    }
  }

  async function resetTo(oid: string, mode: "soft" | "mixed" | "hard") {
    if (!repoPath.value) return;
    await invoke("do_reset", { repoPath: repoPath.value, oid, mode });
  }

  async function revertCommit(oid: string, noCommit: boolean) {
    if (!repoPath.value) return;
    await invoke("do_revert", { repoPath: repoPath.value, oid, noCommit });
  }

  async function cherryPick(oid: string) {
    if (!repoPath.value) return;
    await invoke("do_cherry_pick", { repoPath: repoPath.value, oid });
  }

  async function squashCommits(oids: string[], message: string) {
    if (!repoPath.value) return;
    await invoke("do_squash", { repoPath: repoPath.value, oids, message });
  }

  async function rewordCommit(oid: string, message: string): Promise<string> {
    if (!repoPath.value) return "";
    return invoke<string>("do_reword_commit", { repoPath: repoPath.value, oid, message });
  }

  function clear() {
    ++refreshSeq;
    clearSearch();
    commits.value = [];
    selectedCommit.value = null;
    hasMore.value = true;
  }

  return {
    commits,
    selectedCommit,
    selectedCommitInfo,
    historyQuery,
    historyResults,
    historyOffset,
    historyPending,
    historyError,
    historyAmbiguous,
    historyActive,
    setHistoryQuery,
    clearSearch,
    openHistoryResult,
    loadMoreHistoryResults,
    revealCommit,
    hasMore,
    isLoadingMore,
    refresh,
    loadMore,
    clear,
    resetTo,
    revertCommit,
    cherryPick,
    squashCommits,
    rewordCommit,
  };
}
