<script setup lang="ts">
import { computed, nextTick, ref, watch, onMounted, onUnmounted } from "vue";
import { useSkin } from "@/composables/useSkin";
import { useLog } from "@/composables/useLog";
import { useCommitOverlap } from "@/composables/useCommitOverlap";
import { logError } from "@/composables/useProgress";
import { useBranches } from "@/composables/useBranches";
import RefIcon from "@/components/RefIcon.vue";
import WorktreeBadge from "@/components/WorktreeBadge.vue";
import { useFiles } from "@/composables/useFiles";
import { useRepo } from "@/composables/useRepo";
import type { RefLabel, GraphLine } from "@/types";
import { highlight } from "@/utils/highlight";
import { useI18n } from "@/composables/useI18n";
import { GRAPH_ROW_HEIGHT, commitRow, visibleGraphRows } from "@/utils/graphWindow";

const { skin } = useSkin();
const gitcomet = computed(() => skin.value === "gitcomet");

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
}

const props = defineProps<{ restoring?: boolean }>();

const emit = defineEmits<{
  commit: [];
  discard: [];
  createTag: [target: { oid: string; subject: string }];
  changed: [];
  squash: [payload: { oids: string[] }];
  openWorktree: [branch: string];
  viewportChanged: [];
  reword: [payload: { oid: string; message: string; isHead: boolean }];
}>();

const {
  graphId, readGraphRange, graphCount, graphStart, graphHeadIndex, firstOid, ensureGraphPage,
  commits, selectedCommit, selectedCommitInfo, hasMore, isLoadingMore, loadMore, graphPageError, replacingGraph, refresh, resetTo, revertCommit, cherryPick,
  historyQuery, historyResults, historyPending, historyAmbiguous, historyError, historyOffset,
  historyActive, setHistoryQuery, openHistoryResult, clearSearch, loadMoreHistoryResults, revealCommit,
} = useLog();
const { branches } = useBranches();
const worktreeByBranch = computed(() => new Map(
  branches.value.filter((branch) => !branch.is_remote).map((branch) => [branch.name, branch.worktree]),
));

function worktreeForRef(ref: RefLabel) {
  if (ref.kind === "local-branch") {
    return worktreeByBranch.value.get(ref.name);
  }
}
function canOpenWorktree(ref: RefLabel) {
  const worktree = worktreeForRef(ref);
  return !!worktree && worktree.dirty !== null;
}

function openWorktreeRef(ref: RefLabel, event: MouseEvent) {
  if (!canOpenWorktree(ref)) return;
  event.stopPropagation();
  emit("openWorktree", ref.name);
}
const { i18n } = useI18n();
const selectedOids = ref<string[]>([]);
const selectedParents = computed(() => new Set(selectedCommitInfo.value?.parents));
const overlapSelection = computed(() => {
  const oid = selectedCommit.value;
  if (!oid || oid === "__worktree__") return [];
  return selectedOids.value.includes(oid) ? selectedOids.value : [oid];
});
const {
  enabled: overlapEnabled,
  pinned: overlapPinned,
  focus: overlapFocus,
  pending: overlapPending,
  error: overlapError,
  overlaps,
} = useCommitOverlap(overlapSelection);
const overlapFocused = computed(() => new Set(overlapFocus.value));

function overlapTooltip(oid: string) {
  const match = overlaps.value.get(oid);
  if (!match) return "";
  const names = match.files.slice(0, 20);
  if (match.files.length > names.length) names.push(`+${match.files.length - names.length}`);
  const t = i18n.value.commitOverlap;
  const count = match.files.length ? `${t.column} ${match.files.length}/${match.total}` : null;
  return [count, t[match.kind], ...names].filter(Boolean).join("\n");
}

function toggleOverlapPin(oid: string) {
  overlapEnabled.value = true;
  overlapPinned.value = overlapPinned.value.includes(oid) ? []
    : overlapSelection.value.includes(oid) ? [...overlapSelection.value] : [oid];
}

function pinOverlap() {
  const oid = ctxCommitOid.value;
  closeCtxMenu();
  if (oid) toggleOverlapPin(oid);
}

function toggleOverlap() {
  overlapEnabled.value = !overlapEnabled.value;
  if (!overlapEnabled.value) overlapPinned.value = [];
}

const currentBranch = computed(() => branches.value.find((b) => b.is_current));
function isCurrentBranchRow(c: { refs: { kind: string }[] }): boolean {
  return c.refs.some((r) => r.kind === "current-branch");
}
// Цвета lane — токены --lane-1..6 (main.css); скины переопределяют их отдельно
// от семантических --blue/--green, по умолчанию это те же цвета.
const GRAPH_PALETTE = ["--lane-1", "--lane-2", "--lane-3", "--lane-4", "--lane-5", "--lane-6"];
const GRAPH_COL_W = 14;
const GRAPH_PAD = 8;
const GRAPH_ROW_H = GRAPH_ROW_HEIGHT;
// Кап видимых lane (аналог --graph-lane-limit в git log --graph): колонки за
// пределом клампятся к последней позиции и рисуются приглушённо — ветвистый
// участок в глубине истории не должен раздувать колонку графа для всех строк.
const MAX_VISIBLE_LANES = 10;

function laneX(c: number): number {
  return GRAPH_PAD + Math.min(c, MAX_VISIBLE_LANES) * GRAPH_COL_W;
}
function laneClipped(c: number): boolean {
  return c > MAX_VISIBLE_LANES;
}
function laneColor(colorIdx: number): string {
  return `var(${GRAPH_PALETTE[colorIdx % GRAPH_PALETTE.length]})`;
}
function linePath(l: GraphLine, topRow = false): string {
  const x1 = laneX(l.from_column);
  const x2 = laneX(l.to_column);
  const mid = GRAPH_ROW_H / 2;
  if (l.style === "straight") {
    // На самой верхней строке strand начинается от узла, а не от верха
    // ячейки — чтобы граф заканчивался на коммите (нет «палки» вверх к WT).
    return `M ${x1} ${topRow ? mid : 0} L ${x1} ${GRAPH_ROW_H}`;
  }
  if (l.style === "tip") {
    // Lane появляется на этом коммите впервые — над dot ничего нет.
    return `M ${x1} ${mid} L ${x1} ${GRAPH_ROW_H}`;
  }
  if (l.style === "fork") {
    const cy = (mid + GRAPH_ROW_H) / 2;
    return `M ${x1} ${mid} C ${x1} ${cy} ${x2} ${cy} ${x2} ${GRAPH_ROW_H}`;
  }
  if (topRow) return "";
  const cy = mid / 2;
  return `M ${x1} 0 C ${x1} ${cy} ${x2} ${cy} ${x2} ${mid}`;
}
const graphMaxCol = computed(() => {
  let m = 0;
  for (const c of commits.value) {
    if (c.column > m) m = c.column;
    for (const l of c.lines) {
      if (l.from_column > m) m = l.from_column;
      if (l.to_column > m) m = l.to_column;
    }
  }
  return m;
});
// Ширина колонки графа не сужается при подгрузке истории — только растёт
// (и то до капа), иначе текстовые колонки прыгают по горизонтали при скролле.
const graphMaxColSeen = ref(0);
watch(
  graphMaxCol,
  (m) => {
    if (m > graphMaxColSeen.value) graphMaxColSeen.value = m;
  },
  { immediate: true }
);
const graphColW = computed(() => Math.max(80, laneX(graphMaxColSeen.value) + 16));

// Индекс HEAD-коммита в отфильтрованном списке: ищем по ref-у текущей
// локальной ветки. С `git log --all` HEAD больше не обязательно сверху —
// WT-строка должна стоять прямо перед ним, а не всегда на самом верху.
const headIdx = graphHeadIndex;
const startIndex = computed(() => historyActive.value ? 0 : graphStart.value);
const wtInline = computed(() => !historyActive.value && headIdx.value > 0);
const wtAtTop = computed(() => !historyActive.value && headIdx.value <= 0);
// Колонка для WT, когда он наверху: либо колонка HEAD (если headIdx === 0),
// либо колонка самого первого коммита (detached/нет HEAD в списке).
const wtCol = computed(() => filteredCommits.value[Math.max(0, headIdx.value) - startIndex.value]?.column ?? 0);
// Lane-ы, рисуемые сквозь WT-строку между commits[headIdx-1] и commits[headIdx].
// Берём из `lines` HEAD-коммита: straight и merge-* идут из верхней половины
// ячейки → lane был активен над HEAD → рисуем full-vertical через WT.
// Колонка самого HEAD: если её lane не был активен сверху (tip-коммит),
// рисуем только нижнюю половину под dot, иначе будет «обрубок» вверх.
const wtInlineLines = computed<{ col: number; full: boolean }[]>(() => {
  if (!wtInline.value) return [];
  const next = filteredCommits.value[headIdx.value - startIndex.value];
  if (!next) return [];
  const activeAbove = new Set<number>();
  for (const ln of next.lines) {
    if (ln.style === "straight" || ln.style === "merge-left" || ln.style === "merge-right") {
      activeAbove.add(ln.from_column);
    }
  }
  const out: { col: number; full: boolean }[] = [];
  for (const c of activeAbove) out.push({ col: c, full: true });
  if (!activeAbove.has(next.column)) {
    out.push({ col: next.column, full: false });
  }
  return out.sort((a, b) => a.col - b.col);
});
const { files } = useFiles();
const { repoPath } = useRepo();
watch(repoPath, () => {
  graphMaxColSeen.value = 0;
  selectedOids.value = [];
});

const graphFilter = computed({ get: () => historyQuery.value, set: setHistoryQuery });
const filteredCommits = computed(() => historyActive.value ? historyResults.value : commits.value);

watch([historyQuery, graphId], () => {
  ++selectionRequest;
  selectedOids.value = [];
  rangeAnchor.value = null;
  closeCtxMenu();
});

const repoName = computed(() => {
  if (!repoPath.value) return "";
  const parts = repoPath.value.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1];
});

// Range selection
const rangeAnchor = ref<number | null>(null);
let selectionRequest = 0;

const headOid = firstOid;
const rangeIncludesHead = computed(() =>
  !!headOid.value && selectedOids.value.includes(headOid.value)
);

async function selectCommit(oid: string, extend = false, index = 0) {
  const request = ++selectionRequest;
  if (extend && !historyActive.value && rangeAnchor.value !== null) {
    const lo = Math.min(index, rangeAnchor.value);
    const hi = Math.max(index, rangeAnchor.value);
    try {
      const ids = await readGraphRange(lo, hi + 1, row => row.oid);
      if (selectionRequest !== request || !ids.length) return;
      selectedOids.value = ids;
      selectedCommit.value = oid;
    } catch (error) {
      logError(String(error));
    }
    return;
  }
  rangeAnchor.value = index;
  selectedOids.value = [oid];
  selectedCommit.value = oid;
}

function handleWtClick() {
  ++selectionRequest;
  rangeAnchor.value = null;
  selectedOids.value = [];
  selectedCommit.value = "__worktree__";
}

const ctxMenu = ref<{ x: number; y: number } | null>(null);
const ctxCommitOid = ref<string | null>(null);

function onContextMenu(e: MouseEvent, oid: string) {
  e.preventDefault();
  ctxMenu.value = { x: e.clientX, y: e.clientY };
  ctxCommitOid.value = oid;
}

function closeCtxMenu() {
  ctxMenu.value = null;
  ctxCommitOid.value = null;
}

function ctxAction(action: "commit" | "discard") {
  closeCtxMenu();
  if (action === "commit") emit("commit");
  else emit("discard");
}

function emitAddTag(oid: string | null) {
  if (!oid || oid === "__worktree__") return;
  const c = filteredCommits.value.find((x) => x.oid === oid);
  emit("createTag", { oid, subject: (c?.message ?? "").split('\n')[0] });
}

function ctxCreateTag() {
  const oid = ctxCommitOid.value;
  closeCtxMenu();
  emitAddTag(oid);
}

async function ctxReset(mode: "soft" | "mixed" | "hard") {
  const oid = ctxCommitOid.value;
  closeCtxMenu();
  if (!oid || oid === "__worktree__") return;
  if (mode === "hard" && !window.confirm(
    "Reset --hard discards all uncommitted changes. Continue?"
  )) return;
  try {
    await resetTo(oid, mode);
    emit("changed");
  } catch (e) {
    logError(`Reset failed: ${e}`);
  }
}

async function runRevert(oid: string | null) {
  if (!oid || oid === "__worktree__") return;
  try {
    await revertCommit(oid, false);
  } catch (e) {
    logError(`Revert failed (resolve conflicts if any): ${e}`);
  } finally {
    emit("changed");
  }
}

async function ctxRevert() {
  const oid = ctxCommitOid.value;
  closeCtxMenu();
  await runRevert(oid);
}

async function runCherryPick(oid: string | null) {
  if (!oid || oid === "__worktree__") return;
  try {
    await cherryPick(oid);
  } catch (e) {
    logError(`Cherry-pick failed (resolve conflicts if any): ${e}`);
  } finally {
    emit("changed");
  }
}

async function ctxCherryPick() {
  const oid = ctxCommitOid.value;
  closeCtxMenu();
  await runCherryPick(oid);
}

function ctxSquash() {
  const oids = selectedOids.value.slice(); // newest→oldest (filteredCommits order)
  closeCtxMenu();
  emit("squash", { oids });
}

function ctxReword() {
  const oid = ctxCommitOid.value;
  closeCtxMenu();
  if (!oid || oid === "__worktree__") return;
  const c = filteredCommits.value.find((x) => x.oid === oid);
  if (!c) return;
  const isHead = firstOid.value === oid;
  emit("reword", { oid, message: c.message, isHead });
}

function triggerReword(oid: string | null) {
  if (!oid || oid === "__worktree__") return;
  const c = filteredCommits.value.find((x) => x.oid === oid);
  if (!c) return;
  const isHead = firstOid.value === oid;
  emit("reword", { oid, message: c.message, isHead });
}

const ctxIsWorkingTree = computed(() => ctxCommitOid.value === "__worktree__");
// Шапка меню (опциональный хук .ctx-header): короткий SHA + сабж коммита.
const ctxCommit = computed(() => {
  const oid = ctxCommitOid.value;
  if (!oid || oid === "__worktree__") return null;
  return filteredCommits.value.find((c) => c.oid === oid) ?? null;
});
const canSquash = computed(() =>
  !historyActive.value && selectedOids.value.length >= 2 && rangeIncludesHead.value
);

const changedCount = computed(() => files.value.length);
const isWorkingTreeSelected = computed(() => selectedCommit.value === "__worktree__");

function selectWorkingTree() {
  selectedCommit.value = "__worktree__";
}

function navigateCommits(direction: 'up' | 'down'): void {
  const commits = filteredCommits.value;
  if (commits.length === 0) return;

  // WT-якорь: индекс коммита, перед которым стоит WT-строка
  // (либо headIdx при inline, либо 0 при wtAtTop).
  const wtAnchor = (wtInline.value ? headIdx.value : 0) - startIndex.value;
  const wtIsBefore = wtAtTop.value || wtInline.value; // WT всегда есть

  const isWt = selectedCommit.value === "__worktree__";
  const curIdx = isWt ? -1 : commits.findIndex((c) => c.oid === selectedCommit.value);

  if (direction === 'up') {
    if (isWt) {
      // ArrowUp от WT: на коммит непосредственно над WT
      if (wtInline.value && wtAnchor > 0 && wtAnchor <= commits.length) {
        selectedCommit.value = commits[wtAnchor - 1].oid;
      }
      return;
    }
    if (curIdx < 0) return;
    // Если над текущим коммитом стоит WT — прыгаем на WT
    if (wtIsBefore && curIdx === wtAnchor) {
      selectWorkingTree();
      return;
    }
    if (curIdx > 0) selectedCommit.value = commits[curIdx - 1].oid;
    return;
  }

  // direction === 'down'
  if (isWt) {
    if (wtAnchor >= 0 && wtAnchor < commits.length) selectedCommit.value = commits[wtAnchor].oid;
    return;
  }
  if (curIdx < 0) {
    if (historyActive.value) selectCommit(commits[0].oid);
    return;
  }
  // Если под текущим коммитом стоит WT — прыгаем на WT
  if (wtInline.value && curIdx + 1 === wtAnchor) {
    selectWorkingTree();
    return;
  }
  if (curIdx < commits.length - 1) selectedCommit.value = commits[curIdx + 1].oid;
}

function handleKeyDown(e: KeyboardEvent): void {
  if (e.key === 'F2') {
    e.preventDefault();
    triggerReword(selectedCommit.value);
    return;
  }
  if (e.shiftKey && e.key === 'F7') {
    e.preventDefault();
    emitAddTag(selectedCommit.value);
    return;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    navigateCommits('up');
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    navigateCommits('down');
  }
}

// Глобальный обработчик горячих клавиш — работает независимо от фокуса,
// но не перехватывает ввод в полях.
function isEditableTarget(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable;
}

function onGlobalKeyDown(e: KeyboardEvent): void {
  if (isEditableTarget(e.target)) return;
  // Не выполнять деструктивные хоткеи (cherry-pick/revert), пока поверх графа
  // открыт любой модальный диалог — правило «хоткеи только для верхнего окна».
  if (document.querySelector(".modal-overlay")) return;
  if (e.shiftKey && e.ctrlKey && (e.key === 'M' || e.key === 'm')) {
    e.preventDefault();
    runCherryPick(selectedCommit.value);
  } else if (e.shiftKey && e.altKey && (e.key === 'M' || e.key === 'm' || e.code === 'KeyM')) {
    e.preventDefault();
    runRevert(selectedCommit.value);
  }
}

const graphBodyRef = ref<HTMLElement | null>(null);
const graphHeaderRef = ref<HTMLElement | null>(null);
const loadMoreSentinelRef = ref<HTMLElement | null>(null);
const firstVisibleRow = ref(0);
const viewportHeight = ref(0);
let resizeObserver: ResizeObserver | undefined;
let infiniteIO: IntersectionObserver | null = null;
let graphScrollTop = 0;

const worktreeIndex = computed(() => historyActive.value ? -1 : Math.max(0, headIdx.value));
const rowCount = computed(() => historyActive.value ? historyResults.value.length : graphCount.value + 1);
watch([() => props.restoring, firstVisibleRow, viewportHeight, historyActive, isLoadingMore, replacingGraph, graphStart, graphCount], () => {
  if (props.restoring || historyActive.value || graphPageError.value || replacingGraph.value || isLoadingMore.value) return;
  const first = Math.max(0, firstVisibleRow.value - 1);
  const last = first + Math.ceil(viewportHeight.value / GRAPH_ROW_H);
  const end = graphStart.value + commits.value.length;
  if (first < graphStart.value + 64 && graphStart.value > 0) {
    void ensureGraphPage(Math.max(0, first - 64));
  } else if (last >= end - 64 && end < graphCount.value) {
    void ensureGraphPage(Math.min(graphCount.value - 1, last + 64));
  }
}, { flush: "post" });
const rowWindow = computed(() =>
  visibleGraphRows(firstVisibleRow.value * GRAPH_ROW_H, viewportHeight.value + GRAPH_ROW_H, rowCount.value),
);
const virtualRows = computed(() => {
  const { start, end } = rowWindow.value;
  const worktree = worktreeIndex.value;
  const rows = filteredCommits.value;
  return Array.from({ length: end - start }, (_, i) => {
    const row = start + i;
    const idx = row - Number(worktree >= 0 && row > worktree);
    const commit = row === worktree ? null : rows[idx - startIndex.value];
    return { idx, commit, key: commit?.oid ?? "__worktree__" };
  }).filter(row => row.commit !== undefined);
});

function measureGraph() {
  const body = graphBodyRef.value;
  if (!body) return;
  firstVisibleRow.value = Math.floor(body.scrollTop / GRAPH_ROW_H);
  viewportHeight.value = Math.max(0, body.clientHeight - (graphHeaderRef.value?.offsetHeight ?? 0));
}

function onGraphScroll() {
  measureGraph();
  emit("viewportChanged");
}

function captureViewport() {
  const top = graphBodyRef.value?.scrollTop ?? 0;
  return historyActive.value ? { scrollTop: graphScrollTop, searchScrollTop: top }
    : { scrollTop: top, searchScrollTop: 0 };
}

function restoreViewport(scrollTop: number, searchScrollTop: number) {
  graphScrollTop = scrollTop;
  goToScrollTop(historyActive.value ? searchScrollTop : scrollTop);
}

function goToScrollTop(top: number) {
  if (!graphBodyRef.value) return;
  graphBodyRef.value.scrollTop = top;
  measureGraph();
}

watch(historyActive, async (active) => {
  if (active) graphScrollTop = graphBodyRef.value?.scrollTop ?? 0;
  await nextTick();
  goToScrollTop(active ? 0 : graphScrollTop);
});

watch(repoPath, () => {
  graphScrollTop = 0;
  goToScrollTop(0);
  rangeAnchor.value = null;
  closeCtxMenu();
});

async function retryGraphPage() {
  try {
    await refresh({ silent: true });
    await loadMore();
  } catch (error) {
    logError(String(error));
  }
}

// Догрузка истории при прокрутке: следим за sentinel-элементом в конце
// списка и подтягиваем следующую страницу, когда он попадает в поле
// зрения. Фильтр пропускаем — при пустом результате наблюдатель сорвался
// бы в цикл «грузим всё подряд».
function shouldAutoLoad(): boolean {
  return hasMore.value && !isLoadingMore.value && !historyActive.value && !graphPageError.value && !replacingGraph.value;
}

async function onSentinelIntersect() {
  if (!shouldAutoLoad()) return;
  await loadMore();
  // Если sentinel всё ещё в поле зрения (страница маленькая, окно
  // высокое), IntersectionObserver не сработает повторно сам — нужен
  // ре-observe.
  if (shouldAutoLoad() && infiniteIO && loadMoreSentinelRef.value) {
    infiniteIO.unobserve(loadMoreSentinelRef.value);
    infiniteIO.observe(loadMoreSentinelRef.value);
  }
}

function setupInfiniteScroll() {
  if (infiniteIO) {
    infiniteIO.disconnect();
    infiniteIO = null;
  }
  if (!graphBodyRef.value || !loadMoreSentinelRef.value) return;
  infiniteIO = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) onSentinelIntersect();
    },
    { root: graphBodyRef.value, rootMargin: "300px 0px" },
  );
  infiniteIO.observe(loadMoreSentinelRef.value);
}

// Sentinel может скрываться/появляться (v-if по hasMore/фильтру) — на
// каждое его пересоздание нужен новый observe, иначе старый DOM-узел
// уйдёт в утиль и догрузка больше не сработает.
watch([loadMoreSentinelRef, replacingGraph], setupInfiniteScroll, { flush: "post" });

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeyDown);
  setupInfiniteScroll();
  resizeObserver = new ResizeObserver(measureGraph);
  if (graphBodyRef.value) resizeObserver.observe(graphBodyRef.value);
  if (graphHeaderRef.value) resizeObserver.observe(graphHeaderRef.value);
  measureGraph();
  scrollToSelection();
});
onUnmounted(() => {
  window.removeEventListener("keydown", onGlobalKeyDown);
  resizeObserver?.disconnect();
  infiniteIO?.disconnect();
  infiniteIO = null;
});

function reveal(oid: string) {
  revealCommit(oid);
  requestAnimationFrame(scrollToSelection);
}

defineExpose({ focus: () => graphBodyRef.value?.focus(), reveal, captureViewport, restoreViewport });

function scrollToSelection() {
  if (props.restoring) return;
  const body = graphBodyRef.value;
  const oid = selectedCommit.value;
  if (!body || !oid) return;
  const idx = oid === "__worktree__" ? worktreeIndex.value : filteredCommits.value.findIndex(row => row.oid === oid);
  if (idx < 0) return;
  const row = oid === "__worktree__" ? idx : commitRow(idx + startIndex.value, worktreeIndex.value);
  const top = row * GRAPH_ROW_H;
  if (top < body.scrollTop) goToScrollTop(top);
  else if (top + GRAPH_ROW_H > body.scrollTop + viewportHeight.value) {
    goToScrollTop(top + GRAPH_ROW_H - viewportHeight.value);
  }
}
watch(selectedCommit, scrollToSelection, { flush: "post" });

// Коммиты выше HEAD — это история, существующая только на remote-ах
// (после fetch). Визуально приглушаем, чтобы взгляд цеплялся за «свои».
function isAboveHead(idx: number): boolean {
  const hi = headIdx.value;
  return !historyActive.value && hi > 0 && idx < hi;
}

// «Unpushed» (исходящие, не запушенные) коммиты приходят с бэкенда флагом
// `commit.unpushed` — `git rev-list --branches --not --remotes`. Это надёжнее
// прежней фронтовой эвристики по `ahead`+колонке: корректно при мержах,
// нескольких ветках и любом порядке лога.

const maxAuthorLen = computed(() => {
  let m = 0;
  for (const c of filteredCommits.value) {
    if (c.author.length > m) m = c.author.length;
  }
  return m;
});

function refClass(r: RefLabel): string {
  return `ref-label ref-${r.kind}`;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const hours = String(d.getHours()).padStart(2, "0");
    const mins = String(d.getMinutes()).padStart(2, "0");
    return `${year}-${month}-${day} ${hours}:${mins}`;
  } catch {
    return iso;
  }
}
</script>

<template>
  <div class="commit-graph" :style="{ '--author-col-w': (maxAuthorLen + 2) + 'ch', '--graph-col-w': graphColW + 'px' }" @contextmenu.prevent>
    <div class="panel-title-bar">
      <span v-if="gitcomet" class="panel-title">{{ i18n.gitcomet.history }} <span class="gc-total">{{ historyActive ? historyResults.length : graphCount || commits.length }}</span></span>
      <span v-else class="panel-title">Graph<template v-if="repoName"> | {{ repoName }}</template></span>
      <div class="graph-toolbar">
        <button class="overlap-toggle" type="button" :aria-pressed="overlapEnabled"
          :aria-label="i18n.commitOverlap.title" v-tooltip="i18n.commitOverlap.title"
          @click="toggleOverlap">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none"
            stroke="currentColor" stroke-width="1.25">
            <circle cx="6" cy="8" r="3.75" />
            <circle cx="10" cy="8" r="3.75" />
          </svg>
          <span class="overlap-label">{{ i18n.commitOverlap.title }}</span>
        </button>
        <div class="graph-filter-wrap">
          <input v-model="graphFilter" type="search" class="graph-filter"
            :disabled="!repoPath" :placeholder="i18n.commitGraph.search"
            :aria-label="i18n.commitGraph.search" :title="i18n.commitGraph.searchHint"
            @keydown.enter.prevent.stop="openHistoryResult" @keydown.esc.prevent.stop="clearSearch" />
        </div>
      </div>
    </div>


    <div v-if="overlapError" class="overlap-status" role="alert" :title="overlapError">
      {{ i18n.commitOverlap.error }}
    </div>
    <div v-else-if="overlapPending" class="overlap-status" role="status">{{ i18n.commitOverlap.loading }}</div>
    <div v-if="historyActive" class="overlap-status" role="status" :title="historyError || i18n.commitGraph.searchHint">
      <template v-if="historyPending && historyResults.length && historyOffset === null">{{ i18n.commitGraph.localResults }}</template>
      <template v-else-if="historyPending">{{ i18n.commitGraph.searching }}</template>
      <template v-else-if="historyError">{{ i18n.commitGraph.searchError }}</template>
      <template v-else-if="historyAmbiguous">{{ i18n.commitGraph.ambiguous }}</template>
      <template v-else-if="!historyResults.length">{{ i18n.commitGraph.noResults }}</template>
      <template v-else>{{ i18n.commitGraph.searchResults }}</template>
    </div>
    <div ref="graphBodyRef" class="graph-body" tabindex="0" role="listbox" @keydown="handleKeyDown" @scroll.passive="onGraphScroll">
      <!-- Шапка колонок — опциональный хук: скрыта по умолчанию, скин включает
           её через display. Лежит внутри прокручиваемого .graph-body (sticky),
           чтобы ширины колонок совпадали со строками и с полосой прокрутки. -->
      <div ref="graphHeaderRef" class="graph-header" aria-hidden="true">
        <span class="graph-col graph-col-head"><span class="graph-header-label">{{ i18n.commitGraph.colGraph }}</span></span>
        <span v-if="overlapEnabled" class="overlap-col">{{ i18n.commitOverlap.column }}</span>
        <span class="message-col"><span class="graph-header-label">{{ i18n.commitGraph.colMessage }}</span></span>
        <span class="author-col"><span class="graph-header-label">{{ i18n.commitGraph.colAuthor }}</span></span>
        <span class="date-col"><span class="graph-header-label">{{ i18n.commitGraph.colDate }}</span></span>
        <span class="hash-col"><span class="graph-header-label">{{ i18n.commitGraph.colSha }}</span></span>
      </div>
      <div class="graph-virtual-space" :style="{ height: rowCount * GRAPH_ROW_H + 'px' }">
        <div class="graph-virtual-rows" :style="{ top: rowWindow.start * GRAPH_ROW_H + 'px' }">
          <template v-for="{ commit, idx, key } in virtualRows" :key="key">
            <div
              v-if="!commit"
              class="graph-row wt-row"
              :style="gitcomet ? { '--gc-lane': laneColor(wtCol) } : undefined"
              :class="{ selected: isWorkingTreeSelected }"
              @mousedown.shift.prevent
              @click="handleWtClick"
              @dblclick="emit('commit')"
              @contextmenu="onContextMenu($event, '__worktree__')"
            >
              <div class="graph-col">
                <svg :width="graphColW" height="24" class="graph-svg">
                  <line
                    v-for="ln in wtInlineLines"
                    :key="ln.col"
                    :x1="laneX(ln.col)"
                    :y1="ln.full ? 0 : 12"
                    :x2="laneX(ln.col)"
                    y2="24"
                    :stroke="laneColor(ln.col)"
                    stroke-width="2"
                    stroke-opacity="0.35"
                  />
                  <line
                    v-if="wtAtTop && filteredCommits.length"
                    :x1="laneX(wtCol)" y1="12" :x2="laneX(wtCol)" y2="24"
                    :stroke="laneColor(wtCol)" stroke-width="2" stroke-opacity="0.35"
                  />
                  <circle :cx="laneX(wtCol)" cy="12" r="5" fill="var(--green)" stroke="var(--bg-primary)" stroke-width="1.5" />
                </svg>
              </div>
              <span v-if="overlapEnabled" class="overlap-col"></span>
              <div class="message-col">
                <span v-if="gitcomet" class="wt-label">{{ changedCount ? i18n.gitcomet.changes + ' (' + changedCount + ')' : i18n.gitcomet.clean }}</span>
                <span v-else class="wt-label">Working Tree/Index ({{ changedCount > 0 ? changedCount + ' changed' : 'clean' }})</span>
              </div>
              <span class="author-col"></span>
              <span class="date-col"></span>
              <span class="hash-col"></span>
            </div>

            <div
              v-else
              class="graph-row"
              :style="gitcomet ? { '--gc-lane': laneColor(commit.column) } : undefined"
              :class="{
                selected: selectedCommit === commit.oid,
                'is-parent': selectedParents.has(commit.oid),
                'above-head': isAboveHead(idx),
                'in-range': selectedOids.includes(commit.oid) && selectedOids.length > 1,
                unpushed: commit.unpushed,
                'is-head': isCurrentBranchRow(commit),
                'is-merge': commit.parents.length > 1,
              }"
              @mousedown.shift.prevent
              @click="selectCommit(commit.oid, $event.shiftKey, idx)"
              @contextmenu="onContextMenu($event, commit.oid)"
            >
            <!-- Graph column with SVG lane lines -->
            <div class="graph-col">
              <svg v-if="!historyActive" :width="graphColW" height="24" class="graph-svg">
                <!-- Полу-линия от верха ячейки до dot нужна, только если над этим
                     коммитом стоит WT-строка (наверху над первым или inline над HEAD) —
                     иначе это "обрубок" в воздухе. Для tip-коммита замыкает разрыв,
                     для обычного перекрывается существующей straight без артефактов. -->
                <line
                  v-if="(idx === 0 && wtAtTop) || (wtInline && idx === headIdx)"
                  :x1="laneX(commit.column)"
                  y1="0"
                  :x2="laneX(commit.column)"
                  y2="12"
                  :stroke="laneColor(commit.column)"
                  stroke-width="2"
                  stroke-opacity="0.35"
                />
                <path
                  v-for="(ln, li) in commit.lines"
                  :key="li"
                  class="lane-path"
                  :class="{ 'lane-unpushed': commit.unpushed && (ln.from_column === commit.column || ln.to_column === commit.column) }"
                  :d="linePath(ln, idx === 0)"
                  :stroke="laneColor(ln.color)"
                  stroke-width="2"
                  :stroke-opacity="laneClipped(ln.from_column) || laneClipped(ln.to_column) ? 0.3 : 1"
                  fill="none"
                />
                <g v-if="selectedCommit === commit.oid && commit.parents.length" class="selected-parent-links">
                  <line :x1="laneX(commit.column)" y1="12" :x2="laneX(commit.column)" y2="24" />
                  <path
                    v-for="(ln, index) in commit.lines.filter(line => line.style === 'fork')"
                    :key="index"
                    :d="linePath(ln)"
                  />
                </g>
                <circle
                  v-if="selectedParents.has(commit.oid)"
                  class="parent-ring"
                  :cx="laneX(commit.column)"
                  cy="12"
                  r="7"
                />
                <!-- Незапушенный («исходящий») коммит — залитый кружок цветом
                     --unpushed (per-theme янтарь), как в SmartGit. Запушенные —
                     полые кружки в цвете своего lane. -->
                <circle
                  class="graph-node"
                  :class="{ 'is-unpushed': commit.unpushed, 'is-head': isCurrentBranchRow(commit), 'is-merge': commit.parents.length > 1 }"
                  :cx="laneX(commit.column)"
                  cy="12"
                  r="4"
                  :fill="commit.unpushed ? 'var(--unpushed)' : 'var(--graph-node-fill, var(--bg-primary))'"
                  :stroke="commit.unpushed ? 'var(--unpushed)' : laneColor(commit.column)"
                  stroke-width="2"
                  :opacity="laneClipped(commit.column) ? 0.45 : 1"
                />
              </svg>
            </div>

            <span v-if="overlapEnabled" class="overlap-col">
              <button type="button" class="overlap-cell"
                :class="[overlaps.get(commit.oid)?.kind, { reference: overlapFocused.has(commit.oid) }]"
                :aria-pressed="overlapPinned.includes(commit.oid)"
                :aria-label="overlapPinned.includes(commit.oid) ? i18n.commitOverlap.clear : i18n.commitOverlap.pin"
                v-tooltip="overlapFocused.has(commit.oid)
                  ? (overlapPinned.length ? i18n.commitOverlap.clear : i18n.commitOverlap.pin)
                  : (overlapTooltip(commit.oid) || i18n.commitOverlap.pin)"
                @mousedown.stop @click.stop="toggleOverlapPin(commit.oid)" @keydown.stop>
                <svg v-if="overlapFocused.has(commit.oid)" width="14" height="14" viewBox="0 0 16 16"
                  aria-hidden="true" :fill="overlapPinned.length ? 'currentColor' : 'none'" stroke="currentColor"
                  stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m9 2 5 5-2.2.4-2.5 2.5-.2 2.3-5.3-5.3 2.3-.2 2.5-2.5L9 2ZM6.4 9.6l-3.8 3.8" />
                </svg>
                <template v-else-if="overlaps.get(commit.oid)?.files.length">
                  <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" fill="none"
                    stroke="currentColor" stroke-width="1.5">
                    <circle cx="6" cy="8" r="3.5" />
                    <circle cx="10" cy="8" r="3.5" />
                  </svg>
                  <span class="overlap-count">{{ overlaps.get(commit.oid)?.files.length }}</span>
                </template>
                <span v-else class="overlap-empty" aria-hidden="true">–</span>
              </button>
            </span>

            <!-- Message + refs -->
            <div class="message-col">
              <span class="graph-refs" :title="gitcomet ? commit.refs.map(r => r.name).join(', ') : undefined">
                <template v-if="isCurrentBranchRow(commit)">
                  <span
                    v-if="currentBranch && currentBranch.ahead > 0"
                    class="ref-label ref-ahead"
                    :title="`${currentBranch.ahead} ahead`"
                  >+{{ currentBranch.ahead }}</span>
                  <span
                    v-if="currentBranch && currentBranch.behind > 0"
                    class="ref-label ref-behind"
                    :title="`${currentBranch.behind} behind`"
                  >&minus;{{ currentBranch.behind }}</span>
                </template>
                <component
                  :is="canOpenWorktree(r) ? 'button' : 'span'"
                  v-for="r in commit.refs"
                  :key="`${r.kind}:${r.name}`"
                  :class="refClass(r)"
                  :data-ref="gitcomet ? r.kind : undefined"
                  :type="canOpenWorktree(r) ? 'button' : undefined"
                  :aria-label="canOpenWorktree(r) ? `${i18n.branches.switchWorktree} — ${r.name}` : undefined"
                  @click="openWorktreeRef(r, $event)"
                >
                  <RefIcon v-if="!worktreeForRef(r)" :kind="r.kind" />
                  <WorktreeBadge :worktree="worktreeForRef(r)" />
                  <span v-html="highlight(r.name, graphFilter)" />
                </component>
                <span v-if="gitcomet && commit.refs.length > 1" class="gc-more-refs">+{{ commit.refs.length - 1 }}</span>
              </span>
              <span class="commit-message" v-html="highlight(commit.message.split('\n')[0], graphFilter)" />
            </div>

            <span v-if="gitcomet" class="author-col" :title="commit.author">
              <span class="gc-avatar" aria-hidden="true" :style="{ '--gc-avatar': laneColor(commit.author.charCodeAt(0) || 0) }">{{ initials(commit.author) }}</span>
              <span v-html="highlight(commit.author, graphFilter)" />
            </span>
            <span v-else class="author-col" v-html="highlight(commit.author, graphFilter)" />
            <span class="date-col" v-html="highlight(formatDate(commit.date), graphFilter)" />

            <span class="hash-col" v-html="highlight(commit.short_oid, graphFilter)" />
          </div>
          </template>
        </div>
      </div>

      <button v-if="historyOffset !== null" type="button" class="history-more"
        :disabled="historyPending" @click="loadMoreHistoryResults">
        {{ i18n.commitGraph.moreResults }}
      </button>
      <div
        v-if="hasMore && !historyActive"
        ref="loadMoreSentinelRef"
        class="load-more-sentinel"
      >
        <button v-if="graphPageError" type="button" class="history-more"
          :title="graphPageError" @click="retryGraphPage">{{ i18n.commitGraph.retryPage }}</button>
        <span v-else-if="isLoadingMore">{{ i18n.commitGraph.loadingPage }}</span>
      </div>
    </div>

    <!-- Context menu -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        class="ctx-menu"
        :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="ctxCommit" class="ctx-header">
          <span class="ctx-header-sha">{{ ctxCommit.short_oid }}</span>
          <span class="ctx-header-subject">{{ ctxCommit.message.split('\n', 1)[0] }}</span>
        </div>
        <button class="ctx-item" :disabled="!ctxIsWorkingTree" @click="ctxAction('commit')">
          <span class="ctx-label">Commit</span>
        </button>
        <button class="ctx-item ctx-danger" :disabled="!ctxIsWorkingTree" @click="ctxAction('discard')">
          <span class="ctx-label">Discard</span>
        </button>
        <div class="ctx-separator" />
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="pinOverlap">
          {{ i18n.commitOverlap.pin }}
        </button>
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="ctxCreateTag">
          <span class="ctx-label">Add Tag</span>
          <span class="ctx-shortcut">Shift+F7</span>
        </button>
        <div class="ctx-separator" />
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="ctxCherryPick">
          <span class="ctx-label">Cherry-pick</span>
          <span class="ctx-shortcut">Shift+Ctrl+M</span>
        </button>
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="ctxRevert">
          <span class="ctx-label">Revert</span>
          <span class="ctx-shortcut">Shift+Alt+M</span>
        </button>
        <div class="ctx-separator" />
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="ctxReset('soft')">
          <span class="ctx-label">Reset (soft)</span>
        </button>
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="ctxReset('mixed')">
          <span class="ctx-label">Reset (mixed)</span>
        </button>
        <button class="ctx-item ctx-danger" :disabled="ctxIsWorkingTree" @click="ctxReset('hard')">
          <span class="ctx-label">Reset (hard)</span>
        </button>
        <div class="ctx-separator" />
        <button class="ctx-item" :disabled="ctxIsWorkingTree" @click="ctxReword">
          <span class="ctx-label">Edit Message…</span>
          <span class="ctx-shortcut">F2</span>
        </button>
        <button class="ctx-item" :disabled="!canSquash" @click="ctxSquash">
          <span class="ctx-label">Squash…</span>
        </button>
      </div>
      <div v-if="ctxMenu" class="ctx-backdrop" @click="closeCtxMenu" @contextmenu.prevent="closeCtxMenu" />
    </Teleport>
  </div>
</template>

<style scoped>
.commit-graph {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  container-type: inline-size;
}

.panel-title-bar {
  justify-content: space-between;
}
.graph-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
}
.history-more {
  align-self: flex-start;
  color: var(--accent);
  background: transparent;
  border: 0;
  padding: 6px 12px;
  cursor: pointer;
}
.history-more:disabled { opacity: 0.6; cursor: default; }
.graph-filter-wrap { display: flex; position: relative; min-width: 0; }
.overlap-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 22px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 0 5px;
  background: transparent;
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  white-space: nowrap;
  cursor: pointer;
}
.overlap-toggle:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.overlap-toggle[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-secondary));
  color: var(--text-primary);
}
.overlap-toggle:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.overlap-toggle:disabled { opacity: 0.6; cursor: default; }
@container (max-width: 440px) {
  .overlap-label { display: none; }
}
.overlap-status { padding: 3px 8px; color: var(--text-muted); font-size: var(--font-size-xs); }
.overlap-col {
  display: inline-flex;
  flex: 0 0 54px;
  align-items: center;
  justify-content: center;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}
.overlap-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 29px;
  min-height: 18px;
  padding: 0 3px;
  border: 0;
  border-radius: 3px;
  color: inherit;
  background: transparent;
  cursor: pointer;
  font-size: var(--font-size-xs);
}
.overlap-cell:hover { background: var(--bg-hover); }
.overlap-cell:focus-visible { outline: 1px solid var(--accent); }
.overlap-cell:is(.reference, .subset, .superset, .same) { color: var(--accent); }
.overlap-cell.partial { color: var(--text-secondary); }
.overlap-empty { opacity: 0; }
.overlap-cell:is(:hover, :focus-visible) .overlap-empty { opacity: 1; }
.graph-filter {
  padding: 1px 6px;
  font-size: var(--font-size-xs);
  width: 120px;
  height: 20px;
  border-color: var(--border);
}

/* Шапка колонок — опциональный хук (скрыта; скин включает display: flex).
   Колонки — те же классы, что в строках, поэтому ширины совпадают. */
.graph-header {
  display: none;
  position: sticky;
  top: 0;
  z-index: 2;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  white-space: nowrap;
  user-select: none;
}
/* Ширина колонки автора задана в ch (--author-col-w) и зависит от шрифта
   ячейки, поэтому ячейки шапки держат шрифт строк, а мелкий кегль — только
   у подписи внутри. */
.graph-header-label {
  font-size: var(--font-size-xs);
  overflow: hidden;
  text-overflow: ellipsis;
}

.graph-body {
  overflow-anchor: none;
  flex: 1;
  overflow-y: auto;
  user-select: none;
  -webkit-user-select: none;
}

.graph-virtual-space { position: relative; }
.graph-virtual-rows { position: absolute; inset-inline: 0; }

.graph-row {
  display: flex;
  align-items: center;
  padding: 0 8px;
  cursor: pointer;
  font-size: var(--font-size-sm);
  height: 24px;
  user-select: none;
}
.graph-row:hover {
  background: var(--bg-hover);
}
.graph-row.selected {
  background: var(--bg-surface);
}
.graph-row.in-range {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.graph-row.is-parent {
  background-image: linear-gradient(color-mix(in srgb, var(--accent) 12%, transparent), transparent);
}
.selected-parent-links,
.parent-ring {
  stroke: var(--accent);
  fill: none;
}
.selected-parent-links {
  stroke-width: 3;
}
.parent-ring {
  stroke-width: 1.5;
}
/* Незапушенные («исходящие») коммиты помечаются залитым янтарным кружком
   в графе (см. <circle> в шаблоне) — фон/текст строки не трогаем. */
/* Коммиты выше HEAD: история только с remote-ов, приглушаем. */
/* Коммиты выше HEAD: история только с remote-ов, приглушаем. */
.graph-row.above-head .commit-message,
.graph-row.above-head .author-col,
.graph-row.above-head .date-col,
.graph-row.above-head .hash-col {
  color: var(--text-muted);
  opacity: 0.7;
}
.graph-row.above-head .ref-label {
  opacity: 0.75;
}

.graph-col {
  width: var(--graph-col-w, 80px);
  flex-shrink: 0;
  overflow: hidden;
}
.graph-svg {
  display: block;
}

.message-col {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  margin-right: 12px;
}
.commit-message {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.author-col {
  display: inline-block;
  width: var(--author-col-w, 0);
  max-width: 240px;
  flex-shrink: 0;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-right: 8px;
  font-size: var(--font-size-xs);
}

.date-col {
  width: 130px;
  flex-shrink: 0;
  color: var(--text-muted);
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-xs);
}

@container (max-width: 500px) {
  .author-col { display: none; }
  .date-col { width: 110px; }
}
@container (max-width: 380px) {
  .date-col { display: none; }
}

/* Колонка SHA — опциональный хук (скрыта; скин включает display: block). */
.hash-col {
  display: none;
  width: 70px;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: var(--font-size-xs);
  color: var(--text-muted);
  text-align: right;
  overflow: hidden;
  white-space: nowrap;
}

/* Догрузка истории при прокрутке */
.load-more-sentinel {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 4px 8px;
  font-size: var(--font-size-xs);
  color: var(--text-muted);
}

/* Working tree row */
.wt-label {
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}

.graph-col-head {
  font-size: var(--font-size-xs);
}

.graph-refs { display: contents; }

/* Ref labels */
.ref-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  border-radius: 3px;
  font-size: var(--font-size-xs);
  font-weight: 600;
  line-height: 16px;
  white-space: nowrap;
  flex-shrink: 0;
}
.ref-local-branch {
  background: rgba(166, 227, 161, 0.2);
  color: var(--green);
}
.ref-remote-branch {
  background: rgba(137, 180, 250, 0.15);
  color: var(--blue);
}
.ref-tag {
  background: rgba(249, 226, 175, 0.15);
  color: var(--yellow);
}
.ref-head {
  background: rgba(243, 139, 168, 0.2);
  color: var(--red);
  font-weight: 800;
}
.ref-stash {
  background: rgba(203, 166, 247, 0.15);
  color: var(--purple);
}
.ref-current-branch {
  background: rgba(166, 227, 161, 0.35);
  color: var(--green);
  font-weight: 800;
}
.ref-ahead {
  background: rgba(166, 227, 161, 0.2);
  color: var(--green);
}
.ref-behind {
  background: rgba(243, 139, 168, 0.2);
  color: var(--red);
}
button.ref-label {
  border: 0;
  cursor: pointer;
}
button.ref-label:hover { filter: brightness(1.13); }
button.ref-label:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.ref-label .worktree-badge {
  color: inherit;
}
.ref-label .ref-icon {
  width: 11px;
  height: 11px;
}

/* Context menu */
.ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 999;
}
.ctx-menu {
  position: fixed;
  z-index: 1000;
  min-width: 140px;
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  padding: 4px 0;
}
/* Шапка меню (SHA + сабж) — опциональный хук (скрыта; скин включает). */
.ctx-header {
  display: none;
  gap: 6px;
  /* Длинный сабж не раздувает меню — ширину задают пункты. */
  contain: inline-size;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  white-space: nowrap;
}
.ctx-header-sha {
  flex-shrink: 0;
  font-family: var(--font-mono);
}
.ctx-header-subject {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ctx-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  width: 100%;
  padding: 6px 12px;
  text-align: left;
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  background: none;
  border: none;
  cursor: pointer;
}
.ctx-label {
  white-space: nowrap;
}
.ctx-shortcut {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  white-space: nowrap;
}
.ctx-item:hover:not(:disabled) {
  background: var(--bg-hover);
}
.ctx-item:disabled {
  color: var(--text-muted);
  opacity: 0.4;
  cursor: not-allowed;
}
.ctx-danger {
  color: var(--red);
}
.ctx-danger:hover {
  background: rgba(243, 139, 168, 0.1);
}
.ctx-separator {
  height: 0;
  border-top: 1px solid var(--border);
  margin: 0;
}
</style>
