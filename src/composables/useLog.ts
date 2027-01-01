import { computed, ref, shallowRef, watch } from "vue";
import { invoke, logError, type InvokeOptions } from "@/composables/useProgress";
import type { CommitInfo } from "@/types";
import { useRepo } from "@/composables/useRepo";

const PAGE_SIZE = 500;

const commits = shallowRef<CommitInfo[]>([]);
const selectedCommit = ref<string | null>(null);
const hasMore = ref(false);
const isLoadingMore = ref(false);

const graphPageError = ref("");
let graphId: number | null = null;
let graphRequest = 0;
let refreshSeq = 0;
let loadingPage: symbol | null = null;
const replacingGraph = ref(false);

interface GraphPage {
  commits: CommitInfo[];
  has_more: boolean;
}

function nextGraphRequest() {
  graphRequest = Math.max(Date.now() * 1000, graphRequest + 1);
  return graphRequest;
}

function readPage(id: number, offset: number, options?: InvokeOptions) {
  return invoke<GraphPage>("get_graph_page", { id, offset }, options);
}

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

function stopSearch(path: string | null = null) {
  clearTimeout(searchTimer);
  searchTimer = undefined;
  const id = nextRequestId();
  if (historyPending.value) {
    void invoke("search_history", { repoPath: path, requestId: id, query: "", offset: 0 }, { silent: true })
      .catch(error => logError(String(error)));
  }
  historyPending.value = false;
}

watch(selectedCommit, oid => {
  searchedSelection.value = historyResults.value.find(row => row.oid === oid) ?? null;
}, { flush: "sync" });

function resetResults() {
  historyResults.value = [];
  historyOffset.value = null;
  historyError.value = "";
  historyAmbiguous.value = false;
}

function clearSearch() {
  stopSearch();
  resetResults();
  historyQuery.value = "";
  searchedSelection.value = null;
  selectOnResult = false;
  if (selectedCommit.value !== "__worktree__" && !commits.value.some(row => row.oid === selectedCommit.value)) {
    selectedCommit.value = commits.value[0]?.oid ?? null;
  }
}

async function runSearch(id: number, offset: number, selectExact = true) {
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
    if (offset === 0 && ((result.exact && selectExact) || selectOnResult) && result.commits[0]) {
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
  stopSearch(repoPath.value);
  resetResults();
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

async function restoreHistoryQuery(query: string, minimumResults = 0, selectExact = true) {
  const path = repoPath.value;
  if (!path || !query.trim()) return;
  setHistoryQuery(query);
  clearTimeout(searchTimer);
  searchTimer = undefined;
  const id = requestId;
  await runSearch(id, 0, selectExact);
  if (repoPath.value !== path || id !== requestId) return;

  let current = id;
  while (repoPath.value === path && current === requestId && !historyError.value
      && historyOffset.value !== null && historyResults.value.length < minimumResults) {
    const next = historyOffset.value;
    current = nextRequestId();
    await runSearch(current, next, selectExact);
  }
}

async function restoreCommit(oid: string) {
  if (oid === "__worktree__" || commits.value.some(row => row.oid === oid)) {
    selectedCommit.value = oid;
    return;
  }
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(oid)) return;
  const path = repoPath.value;
  await restoreHistoryQuery(oid);
  if (repoPath.value === path && historyQuery.value === oid && selectedCommit.value !== oid) clearSearch();
}

function clearGraph() {
  ++refreshSeq;
  graphId = null;
  loadingPage = null;
  replacingGraph.value = false;
  commits.value = [];
  selectedCommit.value = null;
  hasMore.value = false;
  isLoadingMore.value = false;
  graphPageError.value = "";
  clearSearch();
  void invoke("open_graph_history", { requestId: nextGraphRequest(), repoPath: null }, { silent: true })
    .catch(error => logError(String(error)));
}

watch(repoPath, clearGraph, { flush: "sync" });

export function useLog() {
  async function refresh(options?: InvokeOptions, minimumRows = 0) {
    const path = repoPath.value;
    if (!path) return;
    const seq = ++refreshSeq;
    try {
      const id = await invoke<number | null>("open_graph_history", {
        repoPath: path, requestId: nextGraphRequest(),
      }, options);
      if (seq !== refreshSeq || id === null) return;
      if (id !== graphId) {
        replacingGraph.value = true;
        loadingPage = null;
        isLoadingMore.value = false;
        const target = Math.max(PAGE_SIZE, commits.value.length, minimumRows);
        const replacement: CommitInfo[] = [];
        let more = true;
        while (more && replacement.length < target) {
          const page = await readPage(id, replacement.length, options);
          if (seq !== refreshSeq) return;
          replacement.push(...page.commits);
          more = page.has_more;
        }
        const refreshSearch = graphId !== null && historyActive.value;
        graphId = id;
        commits.value = replacement;
        hasMore.value = more;
        graphPageError.value = "";
        if (refreshSearch) {
          stopSearch(repoPath.value);
          resetResults();
          void runSearch(nextRequestId(), 0);
        }
      }
      const oid = selectedCommit.value;
      if (oid !== "__worktree__" && searchedSelection.value?.oid !== oid
          && !commits.value.some(c => c.oid === oid)) {
        selectedCommit.value = commits.value[0]?.oid ?? null;
      }
    } catch (error) {
      if (seq !== refreshSeq) return;
      throw error;
    } finally {
      if (seq === refreshSeq) replacingGraph.value = false;
    }
  }

  async function loadMore() {
    const id = graphId;
    if (id === null || isLoadingMore.value || replacingGraph.value || !hasMore.value) return;
    const token = Symbol();
    loadingPage = token;
    isLoadingMore.value = true;
    graphPageError.value = "";
    try {
      const page = await readPage(id, commits.value.length, { silent: true });
      if (loadingPage !== token) return;
      commits.value = [...commits.value, ...page.commits];
      hasMore.value = page.has_more;
    } catch (error) {
      if (loadingPage === token) {
        graphPageError.value = String(error);
        logError(String(error));
      }
    } finally {
      if (loadingPage === token) {
        loadingPage = null;
        isLoadingMore.value = false;
      }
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
    restoreCommit,
    restoreHistoryQuery,
    hasMore,
    graphPageError,
    replacingGraph,
    isLoadingMore,
    refresh,
    loadMore,
    clear: clearGraph,
    resetTo,
    revertCommit,
    cherryPick,
    squashCommits,
    rewordCommit,
  };
}
