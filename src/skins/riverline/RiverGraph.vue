<script setup lang="ts">
// Граф-«река» скина Riverline: история течёт слева направо (новые справа),
// ветки — параллельные течения, слияния — кривые Безье. Данные — те же, что
// у CommitGraph (useLog: коммиты + колонки/линии из Rust `assign_lanes`),
// выбор коммита — через тот же selectedCommit, поэтому детали/файлы/diff
// обновляются как при клике в вертикальном графе.
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useLog } from "@/composables/useLog";
import { useFiles } from "@/composables/useFiles";
import { useRepo } from "@/composables/useRepo";
import { useBranches } from "@/composables/useBranches";
import type { CommitInfo, RefLabel } from "@/types";
import { useRiverlineI18n } from "./i18n";
import {
  BADGE_ROW_H,
  LANE_GAP,
  MAX_LANES,
  PAD_L,
  STEP,
  WT_ID,
  buildAxis,
  buildMiniPaths,
  buildRiver,
  commitsKey,
  isUnpushedLine,
  lanePath,
  laneY,
  nodeX,
  placeBadges,
  relBucket,
  sortRefs,
  totalWidth,
  type RiverNode,
} from "./riverGeometry";

defineProps<{ listOpen: boolean }>();
const emit = defineEmits<{
  toggleList: [];
  /** ПКМ / клавиша меню на узле: контекстное меню коммита в точке у узла. */
  nodeContext: [payload: { id: string; clientX: number; clientY: number }];
  /** Двойной клик / Enter по рабочей копии — диалог коммита. */
  commit: [];
  /** Клавиши, которые обрабатывает вертикальный граф (F2 — reword). */
  forwardKey: [e: KeyboardEvent];
}>();

const { commits, selectedCommit, hasMore, isLoadingMore, loadMore } = useLog();
const { files } = useFiles();
const { repoPath } = useRepo();
const { branches } = useBranches();
const { t, locale } = useRiverlineI18n();

const LANE_PALETTE = ["--lane-1", "--lane-2", "--lane-3", "--lane-4", "--lane-5", "--lane-6"];
function laneColor(idx: number): string {
  return `var(${LANE_PALETTE[idx % LANE_PALETTE.length]})`;
}

const repoName = computed(() => {
  if (!repoPath.value) return "";
  const parts = repoPath.value.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1];
});

// ---------- Модель ----------
// Поллинг App раз в секунду подменяет массив commits даже без изменений —
// геометрию (buildRiver → бейджи, ось, мини-карта) пересчитываем только при
// смене содержимого (commitsKey: порядок oid, refs, unpushed, колонки).
const riverCommits = shallowRef<readonly CommitInfo[]>(commits.value);
let riverKey = commitsKey(commits.value);
watch(commits, (list) => {
  const k = commitsKey(list);
  if (k === riverKey) return;
  riverKey = k;
  riverCommits.value = list;
});
const showWt = computed(() => files.value.length > 0 || selectedCommit.value === WT_ID);
const model = computed(() => buildRiver(riverCommits.value, showWt.value));
const nodes = computed(() => model.value.nodes);

// Высота течений не уменьшается при подгрузке истории (как ширина колонки
// графа в CommitGraph) — иначе ось прыгает при прокрутке.
const maxColSeen = ref(0);
watch(
  () => model.value.maxCol,
  (m) => {
    if (m > maxColSeen.value) maxColSeen.value = m;
  },
  { immediate: true },
);
watch(repoPath, () => {
  maxColSeen.value = 0;
  fromRight = 0;
});

// Строковый ключ: computed с тем же примитивом не будит зависимых, поэтому
// бейджи не пересчитываются, когда поллинг подменяет массив веток.
const headSyncKey = computed(() => {
  const b = branches.value.find((x) => x.is_current);
  return b ? `${b.ahead}/${b.behind}` : "";
});
const headSync = computed(() => {
  if (!headSyncKey.value) return null;
  const [ahead, behind] = headSyncKey.value.split("/").map(Number);
  return { ahead, behind };
});
const badges = computed(() => placeBadges(nodes.value, undefined, headSync.value));
const badgeRows = computed(() => badges.value.reduce((m, b) => Math.max(m, b.row + 1), 0));
const bandH = computed(() => (badgeRows.value ? badgeRows.value * BADGE_ROW_H + 6 : 0));
const laneTop = computed(() => 22 + bandH.value);
const lanesBottom = computed(() => laneTop.value + Math.min(maxColSeen.value, MAX_LANES) * LANE_GAP);
const axisY = computed(() => lanesBottom.value + 26);
const svgH = computed(() => axisY.value + 26);
const svgW = computed(() => totalWidth(nodes.value.length));
const badgeY = (row: number) => laneTop.value - 22 - row * BADGE_ROW_H;

const now = ref(Date.now());
const axis = computed(() => buildAxis(nodes.value, now.value, locale.value));
watch(riverCommits, () => (now.value = Date.now()));

// ---------- Прокрутка и окно видимости ----------
const scrollerEl = ref<HTMLElement | null>(null);
const rootEl = ref<HTMLElement | null>(null);
const scrollLeft = ref(0);
const scrollTop = ref(0);
const viewW = ref(0);
/** Расстояние от правого края контента до левого края вида: держим его при
 *  подгрузке истории слева, чтобы вид не «уезжал». 0 — прижаться к концу. */
let fromRight = 0;

const firstSlot = computed(() => Math.max(0, Math.floor((scrollLeft.value - PAD_L) / STEP) - 3));
const lastSlot = computed(() =>
  Math.min(nodes.value.length - 1, Math.ceil((scrollLeft.value + viewW.value - PAD_L) / STEP) + 3),
);
const visibleNodes = computed(() => nodes.value.slice(firstSlot.value, lastSlot.value + 1));
const inView = (x: number, margin = 160) =>
  x >= scrollLeft.value - margin && x <= scrollLeft.value + viewW.value + margin;

interface Edge {
  key: string;
  d: string;
  stroke: string;
  dim: boolean;
  dashed: boolean;
}

const visibleEdges = computed<Edge[]>(() => {
  const out: Edge[] = [];
  const top = laneTop.value;
  for (const n of visibleNodes.value) {
    const cx = nodeX(n.slot);
    const c = n.commit;
    if (!c) {
      // Ячейка рабочей копии: течения, активные над HEAD, проходят насквозь.
      for (const col of model.value.wtThrough) {
        const y = laneY(col, top);
        out.push({
          key: `wt-through-${col}`,
          d: `M ${cx + STEP / 2} ${y} L ${cx - STEP / 2} ${y}`,
          stroke: laneColor(col),
          dim: col > MAX_LANES,
          dashed: false,
        });
      }
      // Пунктир от рабочей копии к HEAD (левый сосед).
      const head = nodes.value[n.slot - 1];
      if (head) {
        const y = laneY(n.col, top);
        out.push({ key: "wt-link", d: `M ${cx} ${y} L ${nodeX(head.slot)} ${laneY(head.col, top)}`, stroke: "var(--text-muted)", dim: false, dashed: true });
      }
      continue;
    }
    c.lines.forEach((l, i) => {
      const d = lanePath(l, cx, top, n.topRow);
      if (!d) return;
      out.push({
        key: `${n.id}:${i}`,
        d,
        stroke: isUnpushedLine(l, c) ? "var(--unpushed)" : laneColor(l.color),
        dim: l.from_column > MAX_LANES || l.to_column > MAX_LANES,
        dashed: false,
      });
    });
  }
  return out;
});

const visibleBadges = computed(() => badges.value.filter((b) => inView(b.x)));
/** Стебли от подписей к узлам: от верхнего края узла до нижней подписи. */
const visibleStems = computed(() => {
  const lowest = new Map<string, { x: number; row: number }>();
  for (const b of visibleBadges.value) {
    if (b.kind === "more") continue;
    const cur = lowest.get(b.nodeId);
    if (!cur || b.row < cur.row) lowest.set(b.nodeId, { x: b.x, row: b.row });
  }
  const byId = new Map(visibleNodes.value.map((n) => [n.id, n]));
  const out: { key: string; x: number; y1: number; y2: number }[] = [];
  for (const [id, s] of lowest) {
    const n = byId.get(id);
    if (!n) continue;
    out.push({ key: id, x: s.x, y1: badgeY(s.row) + 9, y2: laneY(n.col, laneTop.value) - 8 });
  }
  return out;
});
const visibleTicks = computed(() => axis.value.ticks.filter((tk) => inView(tk.x)));
const visibleGaps = computed(() => axis.value.gaps.filter((x) => inView(x)));

function nodeClass(n: RiverNode) {
  const c = n.commit;
  return {
    sel: selectedCommit.value === n.id,
    wt: !c,
    unpushed: !!c?.unpushed,
    head: !!c && c.refs.some((r) => r.kind === "current-branch" || r.kind === "head"),
    dim: n.clipped,
  };
}
function nodeStroke(n: RiverNode): string {
  if (!n.commit) return "var(--text-secondary)";
  return n.commit.unpushed ? "var(--unpushed)" : laneColor(n.commit.column);
}
function isMerge(n: RiverNode): boolean {
  return (n.commit?.parents.length ?? 0) > 1;
}
function badgeClass(kind: RefLabel["kind"] | "more"): string {
  return `rl-bdg rl-bdg--${kind}`;
}

// ---------- Мини-карта ----------
const miniTop = 8;
const miniPaths = computed(() => buildMiniPaths(model.value, miniTop));
const miniH = computed(() => miniTop * 2 + Math.min(maxColSeen.value, MAX_LANES) * LANE_GAP);
function miniStroke(c: number | "unpushed" | "wt"): string {
  if (c === "unpushed") return "var(--unpushed)";
  if (c === "wt") return "var(--text-muted)";
  return laneColor(c);
}
const miniView = computed(() => {
  const w = svgW.value || 1;
  const left = Math.max(0, Math.min(1, scrollLeft.value / w));
  const width = Math.max(0.01, Math.min(1 - left, viewW.value / w));
  return { left: `${left * 100}%`, width: `${width * 100}%` };
});
const miniEl = ref<HTMLElement | null>(null);
let miniDrag: { offset: number } | null = null;
function miniGo(clientX: number) {
  const el = scrollerEl.value;
  const mm = miniEl.value;
  if (!el || !mm || !miniDrag) return;
  const r = mm.getBoundingClientRect();
  const f = (clientX - r.left - miniDrag.offset) / r.width;
  el.scrollLeft = f * el.scrollWidth;
}
function onMiniDown(e: PointerEvent) {
  const mm = miniEl.value;
  if (!mm || e.button !== 0) return;
  mm.setPointerCapture(e.pointerId);
  const view = mm.querySelector<HTMLElement>(".rl-mini-view");
  const vr = view?.getBoundingClientRect();
  // Схватили рамку — тянем её за точку захвата; клик мимо — центрируем.
  const onView = !!vr && e.clientX >= vr.left && e.clientX <= vr.right;
  miniDrag = { offset: onView && vr ? e.clientX - vr.left : (vr?.width ?? 0) / 2 };
  miniGo(e.clientX);
}
function onMiniMove(e: PointerEvent) {
  if (miniDrag) miniGo(e.clientX);
}
function onMiniUp(e: PointerEvent) {
  miniDrag = null;
  miniEl.value?.releasePointerCapture?.(e.pointerId);
}

// ---------- Прокрутка ----------
const LOAD_EDGE = 900;

function maybeLoadMore() {
  const el = scrollerEl.value;
  if (!el || !hasMore.value || isLoadingMore.value || commits.value.length === 0) return;
  if (el.scrollLeft < LOAD_EDGE) void loadMore();
}

function onScroll() {
  const el = scrollerEl.value;
  if (!el) return;
  scrollLeft.value = el.scrollLeft;
  scrollTop.value = el.scrollTop;
  fromRight = el.scrollWidth - el.scrollLeft;
  if (!kbdCard.value) hover.value = null;
  maybeLoadMore();
}

function onWheel(e: WheelEvent) {
  const el = scrollerEl.value;
  if (!el) return;
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
  if (e.shiftKey) {
    // Shift+колесо — по вертикали (если течений больше, чем влезает).
    el.scrollTop += (e.deltaY || e.deltaX) * k;
    e.preventDefault();
    return;
  }
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    el.scrollLeft += e.deltaY * k;
    e.preventDefault();
  }
}

// После перестройки (подгрузка истории слева, новый коммит справа) держим
// расстояние до правого края — вид остаётся на тех же коммитах.
watch(
  svgW,
  () => {
    const el = scrollerEl.value;
    if (!el) return;
    el.scrollLeft = fromRight > 0 ? el.scrollWidth - fromRight : el.scrollWidth;
    onScroll();
  },
  { flush: "post" },
);

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
function scrollToX(x: number, smooth: boolean) {
  const el = scrollerEl.value;
  if (!el) return;
  el.scrollTo({
    left: Math.max(0, x - el.clientWidth * 0.6),
    behavior: smooth && !reduceMotion.matches ? "smooth" : "auto",
  });
}
function ensureVisible(id: string, smooth: boolean) {
  const n = nodes.value.find((x) => x.id === id);
  const el = scrollerEl.value;
  if (!n || !el) return;
  const x = nodeX(n.slot);
  if (x < el.scrollLeft + 40 || x > el.scrollLeft + el.clientWidth - 40) scrollToX(x, smooth);
}

// Выбор пришёл извне (вертикальный список, история файла, blame) — подкручиваем реку.
let selectFromKeyboard = false;
watch(
  selectedCommit,
  (id) => {
    if (!id) return;
    ensureVisible(id, !selectFromKeyboard);
    selectFromKeyboard = false;
  },
  { flush: "post" },
);

function toSource() {
  scrollerEl.value?.scrollTo({ left: 0, behavior: reduceMotion.matches ? "auto" : "smooth" });
}
function headNode(): RiverNode | undefined {
  return (
    nodes.value.find((n) => n.commit?.refs.some((r) => r.kind === "current-branch")) ??
    nodes.value.find((n) => n.commit?.refs.some((r) => r.kind === "head"))
  );
}
function toHead() {
  const h = headNode();
  if (!h) return;
  selectedCommit.value = h.id;
  scrollToX(nodeX(h.slot), true);
  scrollerEl.value?.focus({ preventScroll: true });
}

// ---------- Наведение: карточка ----------
const hover = ref<{ id: string; left: number; top: number } | null>(null);
const kbdCard = ref(false);
const cardEl = ref<HTMLElement | null>(null);
const hoverNode = computed(() => (hover.value ? nodes.value.find((n) => n.id === hover.value!.id) ?? null : null));

function nodeScreen(n: RiverNode): { x: number; y: number } | null {
  const el = scrollerEl.value;
  const root = rootEl.value;
  if (!el || !root) return null;
  const sr = el.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  return {
    x: sr.left - rr.left + nodeX(n.slot) - el.scrollLeft,
    y: sr.top - rr.top + laneY(n.col, laneTop.value) - el.scrollTop,
  };
}

async function showCard(n: RiverNode, fromKbd: boolean) {
  const p = nodeScreen(n);
  if (!p) return;
  kbdCard.value = fromKbd;
  hover.value = { id: n.id, left: p.x + 18, top: p.y - 24 };
  await nextTick();
  const card = cardEl.value;
  const root = rootEl.value;
  if (!card || !root || !hover.value) return;
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  let left = p.x + 18;
  if (left + w > root.clientWidth - 8) left = p.x - 18 - w;
  left = Math.max(8, left);
  const top = Math.min(Math.max(8, p.y - 24), root.clientHeight - h - 8);
  hover.value = { id: n.id, left, top };
}
function hideCard() {
  hover.value = null;
  kbdCard.value = false;
}

function nodeFromEvent(e: Event): RiverNode | null {
  const g = (e.target as Element | null)?.closest?.("[data-node]");
  const id = g?.getAttribute("data-node");
  if (!id) return null;
  return nodes.value.find((n) => n.id === id) ?? null;
}
function onOver(e: PointerEvent) {
  const n = nodeFromEvent(e);
  if (n && hover.value?.id !== n.id) void showCard(n, false);
}
function onOut(e: PointerEvent) {
  const g = (e.target as Element | null)?.closest?.("[data-node]");
  if (g && !g.contains(e.relatedTarget as Node | null)) hideCard();
}
function select(n: RiverNode) {
  selectedCommit.value = n.id;
}
function onClick(e: MouseEvent) {
  const n = nodeFromEvent(e);
  if (!n) return;
  select(n);
  scrollerEl.value?.focus({ preventScroll: true });
}
function onDblClick(e: MouseEvent) {
  const n = nodeFromEvent(e);
  if (n && !n.commit) emit("commit");
}
function onContext(e: MouseEvent) {
  e.preventDefault();
  const n = nodeFromEvent(e);
  if (!n) return;
  hideCard();
  select(n);
  emit("nodeContext", { id: n.id, clientX: e.clientX, clientY: e.clientY });
}

// ---------- Клавиатура ----------
function onKeydown(e: KeyboardEvent) {
  const list = nodes.value;
  if (list.length === 0) return;
  const cur = list.findIndex((n) => n.id === selectedCommit.value);
  let target = -1;
  if (e.key === "ArrowLeft") target = cur < 0 ? list.length - 1 : Math.max(0, cur - 1);
  else if (e.key === "ArrowRight") target = cur < 0 ? list.length - 1 : Math.min(list.length - 1, cur + 1);
  else if (e.key === "Home") target = 0;
  else if (e.key === "End") target = list.length - 1;
  else if (e.key === "Enter" && cur >= 0 && !list[cur].commit) {
    e.preventDefault();
    emit("commit");
    return;
  } else if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && cur >= 0) {
    e.preventDefault();
    const p = nodeScreen(list[cur]);
    const rr = rootEl.value?.getBoundingClientRect();
    if (p && rr) emit("nodeContext", { id: list[cur].id, clientX: rr.left + p.x + 10, clientY: rr.top + p.y + 10 });
    return;
  } else if (e.key === "F2") {
    emit("forwardKey", e);
    return;
  } else if (e.key === "Escape" && hover.value) {
    hideCard();
    return;
  }
  if (target < 0) return;
  e.preventDefault();
  const n = list[target];
  selectFromKeyboard = true;
  // Карточка покажется после прокрутки — scroll-событие не должно её прятать.
  kbdCard.value = true;
  select(n);
  ensureVisible(n.id, false);
  void nextTick(() => showCard(n, true));
}

// ---------- Карточка: данные ----------
function subject(c: CommitInfo): string {
  return c.message.split("\n")[0];
}
function body(c: CommitInfo): string {
  return c.message.split("\n").slice(1).join("\n").trim();
}
function fullDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale.value === "ru" ? "ru-RU" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
function relDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? relBucket(ms, Date.now(), locale.value).label : "";
}
function chipClass(r: RefLabel): string {
  return `rl-chip-ref rl-chip-ref--${r.kind}`;
}
function chipText(r: RefLabel): string {
  return r.kind === "current-branch" ? `HEAD → ${r.name}` : r.name;
}

// ---------- Жизненный цикл ----------
let ro: ResizeObserver | null = null;
let minuteTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  const el = scrollerEl.value;
  if (el) {
    el.addEventListener("wheel", onWheel, { passive: false });
    ro = new ResizeObserver(() => {
      const changed = viewW.value !== el.clientWidth;
      viewW.value = el.clientWidth;
      // Река сузилась (ресайз окна) — выбранный коммит не теряем.
      if (changed && selectedCommit.value) ensureVisible(selectedCommit.value, false);
      maybeLoadMore();
    });
    ro.observe(el);
    viewW.value = el.clientWidth;
    el.scrollLeft = el.scrollWidth;
    onScroll();
  }
  // Относительные даты на оси сдвигаются со временем.
  minuteTimer = setInterval(() => (now.value = Date.now()), 60_000);
});
onUnmounted(() => {
  scrollerEl.value?.removeEventListener("wheel", onWheel);
  ro?.disconnect();
  if (minuteTimer) clearInterval(minuteTimer);
});

defineExpose({ focus: () => scrollerEl.value?.focus() });
</script>

<template>
  <section ref="rootEl" class="rl-river" @contextmenu.prevent>
    <header class="rl-river-head">
      <h2 class="rl-river-title">
        {{ t.title }}<span v-if="repoName" class="rl-river-sub"> · {{ repoName }}, {{ t.allBranches }}</span>
      </h2>
      <div class="rl-legend" aria-hidden="true">
        <span><i class="rl-lg-dot" />{{ t.legendPushed }}</span>
        <span><i class="rl-lg-dot rl-lg-dot--coral" />{{ t.legendUnpushed }}</span>
        <span><i class="rl-lg-dot rl-lg-dot--wt" />{{ t.legendWorktree }}</span>
        <span><i class="rl-lg-tag" />{{ t.legendTag }}</span>
      </div>
      <div class="rl-river-nav">
        <span v-if="commits.length" class="rl-count">
          <span v-if="isLoadingMore" class="rl-loading">{{ t.loading }}</span>
          {{ t.loaded(commits.length, hasMore) }}
        </span>
        <button type="button" class="rl-chip-btn" :title="t.toSourceTitle" :disabled="!commits.length" @click="toSource">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M7 4L3 8l4 4M3 8h10" /></svg>
          {{ t.toSource }}
        </button>
        <button type="button" class="rl-chip-btn" :title="t.toHeadTitle" :disabled="!commits.length" @click="toHead">
          {{ t.toHead }}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M9 4l4 4-4 4M13 8H3" /></svg>
        </button>
        <button
          type="button"
          class="rl-chip-btn rl-list-btn"
          :aria-pressed="listOpen"
          :title="t.listTitle"
          @click="emit('toggleList')"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M5 4h8M5 8h8M5 12h8" /><circle cx="2.5" cy="4" r=".6" fill="currentColor" /><circle cx="2.5" cy="8" r=".6" fill="currentColor" /><circle cx="2.5" cy="12" r=".6" fill="currentColor" /></svg>
          {{ t.list }}
        </button>
      </div>
    </header>

    <div
      ref="scrollerEl"
      class="rl-river-scroll"
      tabindex="0"
      role="listbox"
      :aria-label="t.riverAria"
      :aria-activedescendant="selectedCommit ? `rl-node-${selectedCommit}` : undefined"
      @scroll.passive="onScroll"
      @keydown="onKeydown"
      @blur="kbdCard && hideCard()"
    >
      <div v-if="!repoPath" class="rl-empty">{{ t.noRepo }}</div>
      <svg
        v-else
        class="rl-river-svg"
        :width="svgW"
        :height="svgH"
        :viewBox="`0 0 ${svgW} ${svgH}`"
        @pointerover="onOver"
        @pointerout="onOut"
        @click="onClick"
        @dblclick="onDblClick"
        @contextmenu="onContext"
      >
        <!-- Зона «сегодня» и ось времени -->
        <rect
          v-if="axis.todayX !== null"
          class="rl-today"
          :x="axis.todayX"
          :y="laneTop - 14"
          :width="Math.max(0, svgW - axis.todayX)"
          :height="axisY - laneTop + 14"
        />
        <line class="rl-axis" :x1="Math.max(8, scrollLeft - 40)" :y1="axisY" :x2="Math.min(svgW - 8, scrollLeft + viewW + 40)" :y2="axisY" />
        <g v-for="tk in visibleTicks" :key="`tk-${tk.x}`">
          <line class="rl-tick-line" :x1="tk.x" :x2="tk.x" :y1="laneTop - 12" :y2="axisY" />
          <line class="rl-axis" :x1="tk.x" :x2="tk.x" :y1="axisY - 4" :y2="axisY + 4" />
          <text class="rl-tick-lbl" :class="{ today: tk.today }" :x="tk.x + 5" :y="axisY + 18">{{ tk.label }}</text>
        </g>
        <path v-for="gx in visibleGaps" :key="`gap-${gx}`" class="rl-squig" :d="`M${gx - 9} ${axisY}q3 -5 6 0t6 0t6 0`" />

        <!-- Течения: широкая полупрозрачная «вода» + основная линия -->
        <path v-for="e in visibleEdges" :key="`b-${e.key}`" class="rl-band" :d="e.d" :stroke="e.stroke" :class="{ dim: e.dim }" />
        <path
          v-for="e in visibleEdges"
          :key="`e-${e.key}`"
          class="rl-edge"
          :d="e.d"
          :stroke="e.stroke"
          :class="{ dim: e.dim, dashed: e.dashed }"
        />

        <!-- Подписи refs над рекой -->
        <line v-for="s in visibleStems" :key="`st-${s.key}`" class="rl-stem" :x1="s.x" :x2="s.x" :y1="s.y1" :y2="s.y2" />
        <g v-for="b in visibleBadges" :key="b.key" :class="badgeClass(b.kind)">
          <rect :x="b.x - b.w / 2" :y="badgeY(b.row) - 9" :width="b.w" height="18" :rx="b.kind === 'tag' ? 3 : 9" />
          <text :x="b.x" :y="badgeY(b.row) + 0.5" text-anchor="middle">{{ b.text }}</text>
        </g>

        <!-- Узлы -->
        <g
          v-for="n in visibleNodes"
          :id="`rl-node-${n.id}`"
          :key="n.id"
          class="rl-node"
          :class="nodeClass(n)"
          :data-node="n.id"
          role="option"
          :aria-selected="selectedCommit === n.id"
          :aria-label="n.commit ? `${n.commit.short_oid} ${subject(n.commit)}` : t.worktree"
          :transform="`translate(${nodeX(n.slot)} ${laneY(n.col, laneTop)})`"
        >
          <circle class="rl-hit" r="12" />
          <circle v-if="nodeClass(n).head" class="rl-halo" r="10" />
          <circle class="rl-ring" r="12" />
          <circle
            class="rl-dot"
            :r="n.commit ? 6 : 8"
            :fill="n.commit?.unpushed ? 'var(--unpushed)' : 'var(--bg-primary)'"
            :stroke="nodeStroke(n)"
          />
          <circle v-if="isMerge(n)" r="2.2" :fill="nodeStroke(n)" class="rl-merge" />
        </g>
      </svg>
    </div>

    <!-- Мини-карта всей загруженной истории -->
    <div
      v-if="repoPath && nodes.length"
      ref="miniEl"
      class="rl-mini"
      role="scrollbar"
      aria-orientation="horizontal"
      :aria-label="t.minimapAria"
      :aria-valuenow="Math.round((scrollLeft / Math.max(1, svgW - viewW)) * 100)"
      aria-valuemin="0"
      aria-valuemax="100"
      @pointerdown="onMiniDown"
      @pointermove="onMiniMove"
      @pointerup="onMiniUp"
      @pointercancel="onMiniUp"
    >
      <span class="rl-mini-lbl">{{ t.allHistory }}</span>
      <svg class="rl-mini-svg" :viewBox="`0 0 ${svgW} ${miniH}`" preserveAspectRatio="none" aria-hidden="true">
        <path v-for="p in miniPaths" :key="p.key" :d="p.d" :stroke="miniStroke(p.color)" />
      </svg>
      <div class="rl-mini-view" :style="miniView" />
    </div>

    <!-- Карточка-подсказка -->
    <div
      v-if="hover && hoverNode"
      ref="cardEl"
      class="rl-card"
      :style="{ left: hover.left + 'px', top: hover.top + 'px' }"
      role="tooltip"
    >
      <template v-if="hoverNode.commit">
        <div class="rl-card-top">
          <i class="rl-card-dot" :style="{ background: nodeStroke(hoverNode) }" />
          <code>{{ hoverNode.commit.short_oid }}</code>
          <span>· {{ relDate(hoverNode.commit.date) }}</span>
          <span v-if="hoverNode.commit.unpushed" class="rl-chip-ref rl-chip-ref--current-branch rl-card-unpushed">{{ t.unpushed }}</span>
        </div>
        <div class="rl-card-subj">{{ subject(hoverNode.commit) }}</div>
        <div v-if="body(hoverNode.commit)" class="rl-card-body">{{ body(hoverNode.commit) }}</div>
        <div class="rl-card-meta">{{ hoverNode.commit.author }} · {{ fullDate(hoverNode.commit.date) }}</div>
        <div v-if="hoverNode.commit.refs.length" class="rl-card-refs">
          <span v-for="r in sortRefs(hoverNode.commit.refs)" :key="r.kind + r.name" :class="chipClass(r)">{{ chipText(r) }}</span>
        </div>
        <div class="rl-card-foot"><code>{{ hoverNode.commit.oid }}</code></div>
        <div class="rl-card-hint">{{ t.hintCommit }}</div>
      </template>
      <template v-else>
        <div class="rl-card-top"><i class="rl-card-dot rl-card-dot--wt" />{{ t.uncommitted }}</div>
        <div class="rl-card-subj">{{ t.worktree }}</div>
        <div class="rl-card-meta">{{ files.length ? t.changed(files.length) : t.clean }}</div>
        <div class="rl-card-hint">{{ t.hintWorktree }}</div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.rl-river {
  position: relative;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background:
    repeating-linear-gradient(180deg, transparent 0 25px, color-mix(in srgb, var(--border) 28%, transparent) 25px 26px),
    var(--bg-primary);
}

.rl-river-head {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 40px;
  padding: 5px 10px 5px 14px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
  flex-shrink: 0;
  user-select: none;
}
.rl-river-title {
  margin: 0;
  font-size: var(--font-size-sm);
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.rl-river-sub {
  color: var(--text-muted);
  font-weight: 400;
}
.rl-legend {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
}
.rl-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.rl-lg-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 2px solid var(--lane-1);
  background: var(--bg-primary);
}
.rl-lg-dot--coral {
  border-color: var(--unpushed);
  background: var(--unpushed);
}
.rl-lg-dot--wt {
  border: 1.5px dashed var(--text-secondary);
}
.rl-lg-tag {
  width: 14px;
  height: 9px;
  border-radius: 2px;
  border: 1.5px solid var(--yellow);
}
.rl-river-nav {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.rl-count {
  font-size: var(--font-size-xs);
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  margin-right: 4px;
}
.rl-loading {
  color: var(--accent);
  margin-right: 6px;
}
.rl-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  white-space: nowrap;
}
.rl-chip-btn:hover:not(:disabled) {
  color: var(--text-primary);
  border-color: var(--rl-reef-2, var(--text-muted));
}
.rl-chip-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.rl-chip-btn[aria-pressed="true"] {
  color: var(--accent);
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 13%, transparent);
  font-weight: 600;
}

.rl-river-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior-x: contain;
  outline: none;
  position: relative;
}
.rl-river-scroll:focus-visible,
:root[data-skin] .rl-river-scroll:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 40%, transparent);
}
.rl-empty {
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  font-size: var(--font-size-sm);
}
.rl-river-svg {
  display: block;
  user-select: none;
}
.rl-river-svg text {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.rl-today {
  fill: color-mix(in srgb, var(--accent) 7%, transparent);
}
.rl-axis {
  stroke: var(--rl-reef-2, var(--border));
  stroke-width: 1;
}
.rl-tick-line {
  stroke: var(--border);
  stroke-dasharray: 2 5;
}
.rl-river-svg .rl-tick-lbl {
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  fill: var(--text-secondary);
}
.rl-river-svg .rl-tick-lbl.today {
  fill: var(--accent);
  font-weight: 600;
}
.rl-squig {
  fill: none;
  stroke: var(--text-muted);
  stroke-width: 1.3;
}

.rl-band {
  fill: none;
  stroke-width: 13;
  /* butt: круглые концы соседних сегментов накладывались бы «бусинами» */
  stroke-linecap: butt;
  opacity: 0.1;
}
.rl-edge {
  fill: none;
  stroke-width: 2.6;
  stroke-linecap: round;
}
.rl-edge.dashed {
  stroke-width: 2;
  stroke-dasharray: 4 5;
}
.rl-edge.dim,
.rl-band.dim {
  opacity: 0.3;
}
.rl-band.dim {
  opacity: 0.04;
}

.rl-stem {
  stroke: var(--rl-reef-2, var(--border));
  stroke-width: 1;
  stroke-dasharray: 2 2;
}
.rl-bdg rect {
  stroke-width: 1.2;
  fill: var(--bg-primary);
}
.rl-river-svg .rl-bdg text {
  font-size: 10.5px;
  font-weight: 500;
  dominant-baseline: central;
}
.rl-bdg--current-branch rect,
.rl-bdg--head rect {
  fill: var(--unpushed);
  stroke: var(--unpushed);
}
.rl-river-svg .rl-bdg--current-branch text,
.rl-river-svg .rl-bdg--head text {
  fill: var(--rl-coral-ink, var(--bg-primary));
  font-weight: 600;
}
.rl-bdg--local-branch rect { stroke: var(--accent); }
.rl-bdg--local-branch text { fill: var(--accent); }
.rl-bdg--remote-branch rect { stroke: var(--blue); stroke-dasharray: 3 2; }
.rl-bdg--remote-branch text { fill: var(--blue); }
.rl-bdg--tag rect { stroke: var(--yellow); }
.rl-bdg--tag text { fill: var(--yellow); }
.rl-bdg--stash rect { stroke: var(--purple); }
.rl-bdg--stash text { fill: var(--purple); }
.rl-bdg--more rect { stroke: var(--border); fill: var(--bg-tertiary); }
.rl-bdg--more text { fill: var(--text-secondary); }

.rl-node {
  cursor: pointer;
}
.rl-hit {
  fill: transparent;
}
.rl-dot {
  stroke-width: 2.6;
  transition: r 0.15s;
}
.rl-node:hover .rl-dot {
  r: 8;
}
.rl-node.wt .rl-dot {
  stroke-dasharray: 3 3;
  stroke-width: 2;
}
.rl-node.wt:hover .rl-dot {
  r: 9;
}
.rl-ring {
  fill: none;
  stroke: var(--accent);
  stroke-width: 2;
  opacity: 0;
}
.rl-node.sel .rl-ring {
  opacity: 1;
}
.rl-node.dim {
  opacity: 0.5;
}
.rl-halo {
  fill: none;
  stroke: var(--unpushed);
  stroke-width: 2;
  opacity: 0.5;
  transform-box: fill-box;
  transform-origin: center;
  animation: rl-halo 2.4s ease-out infinite;
}
@keyframes rl-halo {
  from { transform: scale(0.7); opacity: 0.7; }
  to { transform: scale(1.8); opacity: 0; }
}

.rl-mini {
  position: relative;
  height: 34px;
  flex-shrink: 0;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--rl-abyss, var(--bg-secondary)) 55%, transparent);
  cursor: pointer;
  touch-action: none;
  user-select: none;
}
.rl-mini-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.rl-mini-svg path {
  fill: none;
  stroke-width: 1.6;
  vector-effect: non-scaling-stroke;
}
.rl-mini-view {
  position: absolute;
  top: 3px;
  bottom: 3px;
  min-width: 8px;
  border: 1.5px solid var(--accent);
  border-radius: 5px;
  background: color-mix(in srgb, var(--accent) 13%, transparent);
  cursor: grab;
}
.rl-mini:active .rl-mini-view {
  cursor: grabbing;
}
.rl-mini-lbl {
  position: absolute;
  z-index: 1;
  left: 6px;
  top: 3px;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--bg-primary) 80%, transparent);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
  pointer-events: none;
}

.rl-card {
  position: absolute;
  z-index: 20;
  width: 300px;
  max-width: calc(100% - 16px);
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-tertiary);
  border: 1px solid var(--rl-reef-2, var(--border));
  box-shadow: var(--rl-shadow, 0 16px 40px rgba(0, 0, 0, 0.4));
  pointer-events: none;
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
}
.rl-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.rl-card-top code,
.rl-card-foot code {
  font-family: var(--font-mono);
}
.rl-card-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.rl-card-dot--wt {
  border: 1.5px dashed var(--text-secondary);
}
.rl-card-unpushed {
  margin-left: auto;
}
.rl-card-subj {
  margin: 5px 0 3px;
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.rl-card-body {
  margin-bottom: 4px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.rl-card-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.rl-card-foot {
  margin-top: 7px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.rl-card-hint {
  margin-top: 3px;
  color: var(--text-muted);
  font-size: 11px;
}
.rl-chip-ref {
  font: 500 11px var(--font-mono);
  padding: 0 7px;
  line-height: 17px;
  border-radius: 999px;
  border: 1px solid currentColor;
  white-space: nowrap;
}
.rl-chip-ref--current-branch,
.rl-chip-ref--head {
  background: var(--unpushed);
  border-color: var(--unpushed);
  color: var(--rl-coral-ink, var(--bg-primary));
}
.rl-chip-ref--local-branch { color: var(--accent); }
.rl-chip-ref--remote-branch { color: var(--blue); border-style: dashed; }
.rl-chip-ref--tag { color: var(--yellow); border-radius: 4px; }
.rl-chip-ref--stash { color: var(--purple); }

@container (max-width: 820px) {
  .rl-legend,
  .rl-river-sub {
    display: none;
  }
}
@container (max-width: 560px) {
  .rl-count {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rl-halo {
    animation: none;
    opacity: 0.4;
  }
  .rl-dot {
    transition: none;
  }
}
</style>
