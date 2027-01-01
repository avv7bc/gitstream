import { computed, ref, shallowRef, watch } from "vue";
import { invoke, logError, type InvokeOptions } from "@/composables/useProgress";
import type { CommitInfo } from "@/types";
import { filterCommits } from "@/utils/commitFilter";
import { useRepo } from "@/composables/useRepo";

const PAGE_SIZE = 500;
const WINDOW_SIZE = PAGE_SIZE * 5;
const graphStart = ref(0);
const graphCount = ref(0);
const graphHeadIndex = ref(-1);
const firstOid = ref<string | null>(null);
const graphSelection = shallowRef<CommitInfo | null>(null);


const commits = shallowRef<CommitInfo[]>([]);
const selectedCommit = ref<string | null>(null);
const hasMore = ref(false);
const isLoadingMore = ref(false);

const graphPageError = ref("");
const graphId = ref<number | null>(null);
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

interface GraphWindow extends GraphPage {
  count: number;
  start: number;
  head_index: number;
  first: CommitInfo | null;
  selected: CommitInfo | null;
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
  ?? (graphSelection.value?.oid === selectedCommit.value ? graphSelection.value : null)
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
  if (graphSelection.value?.oid !== oid) {
    graphSelection.value = commits.value.find(row => row.oid === oid) ?? null;
  }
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
  if (selectedCommit.value !== "__worktree__" && !selectedCommitInfo.value) {
    selectedCommit.value = firstOid.value;
  }
}

async function runSearch(id: number, offset: number, selectExact = true) {
  const path = repoPath.value;
  if (!path) return;
  const query = historyQuery.value.trim();
  historyPending.value = true;
  const preview = offset === 0 ? setTimeout(() => {
    if (id === requestId && repoPath.value === path) {
      historyResults.value = filterCommits(commits.value, query).slice(0, 100);
    }
  }, 125) : undefined;
  try {
    const result = await invoke<HistoryResults>("search_history", {
      repoPath: path, requestId: id, query, offset,
    }, { silent: true });
    if (id !== requestId || repoPath.value !== path) return;
    const previous = offset === 0 ? [] : historyResults.value;
    const seen = new Set(previous.map(row => row.oid));
    historyResults.value = [...previous, ...result.commits.filter(row => !seen.has(row.oid))];
    historyOffset.value = result.next_offset;
    historyAmbiguous.value = result.ambiguous;
    if (offset === 0 && ((result.exact && selectExact) || selectOnResult) && result.commits[0]) {
      searchedSelection.value = result.commits[0];
      selectedCommit.value = result.commits[0].oid;
    }
  } catch (error) {
    if (id !== requestId || repoPath.value !== path) return;
    if (!offset) historyResults.value = [];
    historyError.value = String(error);
    logError(historyError.value);
  } finally {
    clearTimeout(preview);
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
  }, Array.from(value.trim()).length >= 3 ? 65 : 180);
}

function openHistoryResult() {
  if (!historyActive.value) return;
  if (searchTimer !== undefined && historyPending.value) {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    selectOnResult = true;
    void runSearch(requestId, 0);
  } else if (historyPending.value && historyOffset.value === null) {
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
  if (oid === "__worktree__" || graphSelection.value?.oid === oid || commits.value.some(row => row.oid === oid)) {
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
  graphId.value = null;
  loadingPage = null;
  replacingGraph.value = false;
  commits.value = [];
  graphStart.value = graphCount.value = 0;
  graphHeadIndex.value = -1;
  firstOid.value = null;
  graphSelection.value = null;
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
  async function refresh(options?: InvokeOptions, minimumRows = 0, restoreOid?: string | null, anchor?: number) {
    const path = repoPath.value;
    if (!path) return;
    const seq = ++refreshSeq;
    try {
      const id = await invoke<number | null>("open_graph_history", {
        repoPath: path, requestId: nextGraphRequest(),
      }, options);
      if (seq !== refreshSeq || id === null) return;
      const changed = id !== graphId.value;
      if (changed) {
        replacingGraph.value = true;
        loadingPage = null;
        isLoadingMore.value = false;
        const target = Math.max(PAGE_SIZE, graphCount.value, minimumRows);
        const selectedOid = restoreOid ?? selectedCommit.value;
        const window = target > PAGE_SIZE
          ? await invoke<GraphWindow>("get_graph_window", {
              id, minimumRows: target, selectedOid,
              anchor: anchor ?? (graphCount.value ? graphStart.value + PAGE_SIZE : target - 1),
            }, options)
          : null;
        const page = window ?? await readPage(id, 0, options);
        if (seq !== refreshSeq) return;
        const selected = window?.selected ?? page.commits.find(c => c.oid === selectedOid);
        const first = window?.first ?? page.commits[0];
        graphStart.value = window?.start ?? 0;
        graphCount.value = window?.count ?? page.commits.length;
        graphHeadIndex.value = window?.head_index ?? findHead(page.commits, 0);
        firstOid.value = first?.oid ?? null;
        graphSelection.value = selected ?? first ?? null;
        const refreshSearch = graphId.value !== null && historyActive.value;
        graphId.value = id;
        commits.value = page.commits;
        if (selected && restoreOid === selected.oid) selectedCommit.value = restoreOid;
        hasMore.value = page.has_more;
        graphPageError.value = "";
        if (refreshSearch) {
          stopSearch(repoPath.value);
          resetResults();
          void runSearch(nextRequestId(), 0);
        }
      }
      if (selectedCommit.value !== "__worktree__" && !selectedCommitInfo.value) {
        selectedCommit.value = firstOid.value;
      }
      return changed;
    } catch (error) {
      if (seq !== refreshSeq) return;
      throw error;
    } finally {
      if (seq === refreshSeq) replacingGraph.value = false;
    }
  }

  function findHead(rows: CommitInfo[], offset: number) {
    const index = rows.findIndex(c => c.refs.some(r => r.kind === "current-branch"));
    return index < 0 ? -1 : offset + index;
  }

  async function readGraphRange<T>(from: number, to: number, project: (row: CommitInfo) => T) {
    const id = graphId.value;
    if (id === null || from < 0 || to > graphCount.value) return [];
    const result: T[] = [];
    for (let offset = from - from % PAGE_SIZE; offset < to; offset += PAGE_SIZE) {
      const local = offset - graphStart.value;
      const rows = local >= 0 && local < commits.value.length
        ? commits.value.slice(local, local + PAGE_SIZE)
        : (await readPage(id, offset, { silent: true })).commits;
      if (id !== graphId.value) return [];
      result.push(...rows.slice(Math.max(0, from - offset), to - offset).map(project));
    }
    return result;
  }

  // Смещения строк глобальные. При скролле назад страницы уже лежат в файле снимка.
  async function ensureGraphPage(index: number, append = false) {
    const id = graphId.value;
    if (id === null || isLoadingMore.value || replacingGraph.value) return;
    if (append ? !hasMore.value : index < 0 || index >= graphCount.value) return;
    const start = graphStart.value;
    const end = start + commits.value.length;
    if (!append && index >= start && index < end) return;
    const token = Symbol();
    loadingPage = token;
    isLoadingMore.value = true;
    graphPageError.value = "";
    try {
      if (append) {
        const offset = graphCount.value;
        const page = await readPage(id, offset, { silent: true });
        if (loadingPage !== token) return;
        if (graphHeadIndex.value < 0) graphHeadIndex.value = findHead(page.commits, offset);
        const rows = end === offset ? [...commits.value, ...page.commits] : page.commits;
        if (rows.length > WINDOW_SIZE) rows.splice(0, PAGE_SIZE);
        graphCount.value += page.commits.length;
        graphStart.value = graphCount.value - rows.length;
        commits.value = rows;
        hasMore.value = page.has_more;
      } else {
        const pageStart = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
        const nextStart = Math.max(0, Math.min(pageStart - PAGE_SIZE * 2,
          Math.ceil(graphCount.value / PAGE_SIZE) * PAGE_SIZE - WINDOW_SIZE));
        const limit = Math.min(nextStart + WINDOW_SIZE, graphCount.value);
        const rows = await readGraphRange(nextStart, limit, row => row);
        if (loadingPage !== token) return;
        graphStart.value = nextStart;
        commits.value = rows;
      }
      graphSelection.value = commits.value.find(c => c.oid === selectedCommit.value) ?? graphSelection.value;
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

  function loadMore() {
    return ensureGraphPage(graphCount.value, true);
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
    graphId, readGraphRange, graphStart, graphCount, graphHeadIndex, firstOid, ensureGraphPage,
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
