<script setup lang="ts">
// Раскладка скина Riverline («поток»):
//
//   ┌──────────────── Река: граф истории слева направо ────────────────┐
//   │  течения-ветки, refs над точками, ось времени, мини-карта        │
//   ├──────────────────────────── ═ ───────────────────────────────────┤
//   │ Repos    │ Детали      │ Файлы        │ Diff                     │
//   │ Branches │             │              │                          │
//   └──────────┴─────────────┴──────────────┴──────────────────────────┘
//
// «Список» (вертикальный CommitGraph, слот `graph`) — выдвижная панель слева
// поверх реки и навигатора: ширину у diff не отнимает. Смонтирован всегда
// (v-show): в нём контекстное меню коммитов, фильтр и клавиатура.
// Узкое окно (нижний ряд < COMPACT_W): «Детали» и «Файлы» складываются в одну
// колонку с вкладками — оба слота остаются смонтированными (v-show), DOM тот же.
// Правый клик по узлу реки открывает меню коммита через GRAPH_API прямо у узла,
// «Список» при этом не открывается (меню CommitGraph телепортировано в body).
// Размеры — usePanelResize под ключом gitstream-layout-riverline.
import { computed, inject, nextTick, onMounted, onUnmounted, ref } from "vue";
import { usePanelResize } from "./usePanelResize";
import { GRAPH_API, LAYOUT_HOOKS, type LayoutAction } from "./index";
import RiverGraph from "@/skins/riverline/RiverGraph.vue";
import { useRiverlineI18n } from "@/skins/riverline/i18n";

const emit = defineEmits<{ commit: []; discard: []; action: [LayoutAction] }>();

const LAYOUT_KEY = "gitstream-layout-riverline";
const LIST_KEY = "gitstream-layout-riverline:list";
const TAB_KEY = "gitstream-layout-riverline:tab";
/** Ширина нижнего ряда, ниже которой детали и файлы — одна колонка с вкладками. */
const COMPACT_W = 1180;

const sizes = usePanelResize(LAYOUT_KEY, {
  riverHeight: { initial: 300, min: 170, axis: "y" },
  navWidth: { initial: 220, min: 150, axis: "x" },
  detailsWidth: { initial: 290, min: 180, axis: "x" },
  filesWidth: { initial: 320, min: 200, axis: "x" },
  midWidth: { initial: 320, min: 220, axis: "x" },
  reposHeight: { initial: null, min: 60, axis: "y" },
  // Панель слева, ручка у её правого края: тянем вправо — шире.
  listWidth: { initial: 480, min: 300, axis: "x" },
});

const { t } = useRiverlineI18n();
const graphApi = inject(GRAPH_API, null);
const hooks = inject(LAYOUT_HOOKS, null);

const riverEl = ref<HTMLElement | null>(null);
const reposEl = ref<HTMLElement | null>(null);
const lowerEl = ref<HTMLElement | null>(null);
const midEl = ref<HTMLElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const riverRef = ref<InstanceType<typeof RiverGraph> | null>(null);

function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStore(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* storage недоступен — состояние живёт до перезапуска */
  }
}

// ---------- «Список» ----------
const listOpen = ref(readStore(LIST_KEY) === "1");
function setListOpen(v: boolean) {
  listOpen.value = v;
  writeStore(LIST_KEY, v ? "1" : "0");
}
async function toggleList() {
  const open = !listOpen.value;
  setListOpen(open);
  await nextTick();
  // Открыли — клавиатура сразу в списке; закрыли — обратно на реку.
  if (open) graphApi?.focus();
  else riverRef.value?.focus();
}
function closeList() {
  setListOpen(false);
  riverRef.value?.focus();
}
/** Esc внутри «Списка» (не в поле ввода) — закрыть панель. Диалоги App
 *  перехватывают Esc раньше (capture), сюда он доходит, только если их нет. */
function onListKeydown(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  e.preventDefault();
  closeList();
}
/** Ручка ширины: если панель упёрлась в max-width, тянем от фактической ширины. */
function startListResize(e: MouseEvent) {
  const el = listEl.value;
  if (el) sizes.values.listWidth = el.offsetWidth;
  sizes.start(e, "listWidth");
}

/**
 * ПКМ / клавиша меню по узлу реки: коммит уже выбран рекой; меню CommitGraph
 * открывается в переданной точке (у узла). Река при этом не меняет размер,
 * поэтому узел остаётся на месте.
 */
async function onNodeContext(p: { id: string; clientX: number; clientY: number }) {
  if (!graphApi) return;
  graphApi.openContextMenu(p.id, p.clientX, p.clientY);
  // HEAD у правого края реки: меню не должно уходить за окно — после отрисовки
  // меряем его и переоткрываем по другую сторону от узла.
  await nextTick();
  const menu = document.querySelector<HTMLElement>("body > .ctx-menu");
  if (!menu) return;
  const r = menu.getBoundingClientRect();
  let x = p.clientX;
  let y = p.clientY;
  if (x + r.width > window.innerWidth - 4) x = Math.max(4, p.clientX - r.width);
  if (y + r.height > window.innerHeight - 4) y = Math.max(4, window.innerHeight - r.height - 4);
  if (x !== p.clientX || y !== p.clientY) graphApi.openContextMenu(p.id, x, y);
}

/** F2 в реке — reword выбранного коммита, как в вертикальном графе. */
function forwardKey(e: KeyboardEvent) {
  const body = listEl.value?.querySelector<HTMLElement>(".graph-body");
  if (!body) return;
  e.preventDefault();
  body.dispatchEvent(
    new KeyboardEvent("keydown", { key: e.key, code: e.code, shiftKey: e.shiftKey, bubbles: true, cancelable: true }),
  );
}

// ---------- Компактный режим: детали + файлы во вкладках ----------
const lowerW = ref(Number.POSITIVE_INFINITY);
const compact = computed(() => lowerW.value < COMPACT_W);
type Tab = "details" | "files";
const tab = ref<Tab>(readStore(TAB_KEY) === "details" ? "details" : "files");
function setTab(v: Tab, focus = false) {
  tab.value = v;
  writeStore(TAB_KEY, v);
  if (focus) void nextTick(() => midEl.value?.querySelector<HTMLElement>(`#rl-tab-${v}`)?.focus());
}
function onTabKeydown(e: KeyboardEvent) {
  if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
    e.preventDefault();
    const next: Tab =
      e.key === "Home" ? "details" : e.key === "End" ? "files" : tab.value === "details" ? "files" : "details";
    setTab(next, true);
  }
}

let ro: ResizeObserver | null = null;
onMounted(() => {
  const el = lowerEl.value;
  if (el) {
    lowerW.value = el.clientWidth;
    ro = new ResizeObserver(() => (lowerW.value = el.clientWidth));
    ro.observe(el);
  }
  // После reword/squash: «Список» закрыт — фокус на реку (скрытый .graph-body
  // фокус не примет); открыт — пусть App фокусирует вертикальный граф.
  hooks?.setFocusHandler(() => {
    if (listOpen.value || !riverRef.value) return false;
    riverRef.value.focus();
    return true;
  });
});
onUnmounted(() => {
  ro?.disconnect();
  hooks?.setFocusHandler(null);
});
</script>

<template>
  <div class="app-body layout-riverline" :class="{ 'rl-compact': compact, 'rl-list-open': listOpen }">
    <div class="rl-main">
      <div ref="riverEl" class="rl-river-pane" :style="{ height: sizes.px('riverHeight') }">
        <RiverGraph
          ref="riverRef"
          :list-open="listOpen"
          @toggle-list="toggleList"
          @node-context="onNodeContext"
          @commit="emit('commit')"
          @forward-key="forwardKey"
        />
      </div>

      <div
        class="resize-handle-h rl-river-split"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="t.resizeRiver"
        @mousedown="sizes.start($event, 'riverHeight', riverEl)"
      />

      <div ref="lowerEl" class="rl-lower">
        <aside class="rl-nav" :style="{ width: sizes.px('navWidth') }">
          <div ref="reposEl" class="rl-pane rl-repos" :style="sizes.flexBox('reposHeight')">
            <slot name="repos" />
          </div>
          <div class="resize-handle-h" @mousedown="sizes.start($event, 'reposHeight', reposEl)" />
          <div class="rl-pane rl-branches">
            <slot name="branches" />
          </div>
        </aside>

        <div class="resize-handle-v" @mousedown="sizes.start($event, 'navWidth')" />

        <!-- В широком режиме .rl-mid — display: contents (колонки — дети .rl-lower);
             в компактном — одна колонка с вкладками. DOM одинаковый: слоты не перемонтируются. -->
        <div
          ref="midEl"
          class="rl-mid"
          :class="{ 'rl-mid--tabs': compact }"
          :style="compact ? { width: sizes.px('midWidth') } : undefined"
        >
          <div v-if="compact" class="rl-tabs" role="tablist" :aria-label="t.tabsAria" @keydown="onTabKeydown">
            <button
              id="rl-tab-details"
              type="button"
              role="tab"
              class="rl-tab"
              :aria-selected="tab === 'details'"
              aria-controls="rl-panel-details"
              :tabindex="tab === 'details' ? 0 : -1"
              @click="setTab('details')"
            >
              {{ t.tabDetails }}
            </button>
            <button
              id="rl-tab-files"
              type="button"
              role="tab"
              class="rl-tab"
              :aria-selected="tab === 'files'"
              aria-controls="rl-panel-files"
              :tabindex="tab === 'files' ? 0 : -1"
              @click="setTab('files')"
            >
              {{ t.tabFiles }}
            </button>
          </div>

          <div
            v-show="!compact || tab === 'details'"
            id="rl-panel-details"
            class="rl-pane rl-details"
            :role="compact ? 'tabpanel' : undefined"
            :aria-labelledby="compact ? 'rl-tab-details' : undefined"
            :style="compact ? undefined : { width: sizes.px('detailsWidth') }"
          >
            <slot name="details" />
          </div>

          <div v-show="!compact" class="resize-handle-v" @mousedown="sizes.start($event, 'detailsWidth')" />

          <div
            v-show="!compact || tab === 'files'"
            id="rl-panel-files"
            class="rl-pane rl-files"
            :role="compact ? 'tabpanel' : undefined"
            :aria-labelledby="compact ? 'rl-tab-files' : undefined"
            :style="compact ? undefined : { width: sizes.px('filesWidth') }"
          >
            <slot name="files" />
          </div>
        </div>

        <div
          class="resize-handle-v"
          @mousedown="compact ? sizes.start($event, 'midWidth', midEl) : sizes.start($event, 'filesWidth')"
        />

        <div class="rl-pane rl-diff">
          <slot name="diff" />
        </div>
      </div>
    </div>

    <!-- Выдвижная панель «Список» поверх реки и навигатора: вертикальный CommitGraph, смонтирован всегда -->
    <aside
      v-show="listOpen"
      ref="listEl"
      class="rl-pane rl-list"
      :aria-label="t.listAria"
      :style="{ width: sizes.px('listWidth') }"
      @keydown="onListKeydown"
    >
      <slot name="graph" />
      <div
        class="resize-handle-v rl-list-split"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t.resizeList"
        @mousedown="startListResize"
      />
    </aside>
  </div>
</template>

<style scoped>
.app-body {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 0 10px 6px;
  background: transparent;
}

.rl-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rl-river-pane {
  height: 300px;
  min-height: 170px;
  /* Низкое окно: река уступает место нижнему ряду (diff). */
  max-height: 45%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}
.rl-river-pane > :deep(*) {
  flex: 1;
  min-height: 0;
}

.rl-lower {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.rl-nav {
  flex: 0 1 auto;
  min-width: 150px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.rl-repos {
  flex: 1;
}
.rl-branches {
  flex: 2;
}

.rl-pane {
  min-height: 0;
  overflow: hidden;
  background: var(--bg-primary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}

/* Широкий режим: обёртка не участвует в раскладке. */
.rl-mid {
  display: contents;
}
.rl-details {
  flex: 0 1 auto;
  min-width: 180px;
}
.rl-files {
  flex: 0 1 auto;
  min-width: 200px;
}

/* Компактный режим: детали и файлы — одна колонка с вкладками. */
.rl-mid--tabs {
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-width: 220px;
  gap: 6px;
  overflow: hidden;
}
.rl-mid--tabs .rl-details,
.rl-mid--tabs .rl-files {
  flex: 1;
  min-width: 0;
  width: auto;
}

.rl-tabs {
  display: flex;
  flex-shrink: 0;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-primary);
}
.rl-tab {
  flex: 1;
  height: 26px;
  border-radius: calc(var(--radius-lg) - 2px);
  font-size: var(--font-size-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
  background: transparent;
}
.rl-tab:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.rl-tab[aria-selected="true"] {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.rl-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.rl-diff {
  flex: 1;
  /* diff всегда читаем: остальные колонки ужимаются до своих min-width. */
  min-width: 340px;
}

/* «Список» — выдвижная панель слева поверх реки и навигатора. */
.rl-list {
  position: absolute;
  z-index: 40;
  top: 0;
  bottom: 6px;
  left: 10px;
  min-width: 300px;
  /* Справа всегда остаётся место под diff. */
  max-width: calc(100% - 480px);
  display: flex;
  flex-direction: column;
  box-shadow: var(--rl-menu-shadow, 0 14px 34px rgba(0, 0, 0, 0.45));
  animation: rl-list-in 0.2s ease-out;
}
.rl-list > :deep(*:first-child) {
  flex: 1;
  min-height: 0;
}
.rl-list-split {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 6px;
  z-index: 1;
}
@keyframes rl-list-in {
  from {
    opacity: 0;
    transform: translateX(-24px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .rl-list {
    animation: none;
  }
}
</style>
