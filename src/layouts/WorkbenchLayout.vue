<script setup lang="ts">
// Раскладка скина Workbench («верстак»): интерфейс вокруг процесса коммита.
//
//   Навигатор (repos / branches) | Центр                         | История (graph)
//                                |  дорожки Изменено→Подготовлено→Коммит
//                                |  (или детали + файлы коммита)
//                                |  ─────────────────────────────
//                                |  diff
//
// Панели — «листы бумаги» на сером столе (стили — src/styles/skins/workbench.css).
// Слоты рендерятся ровно один раз; details/files при рабочей копии прячутся
// через v-show (FileList остаётся смонтированным ради своих клавиш).
import { computed, inject, onMounted, onUnmounted, ref, watch } from "vue";
import { usePanelResize } from "./usePanelResize";
import { LAYOUT_HOOKS, type LayoutAction } from "./index";
import { useLog } from "@/composables/useLog";
import { useFiles } from "@/composables/useFiles";
import { useRepo } from "@/composables/useRepo";
import WorkbenchLanes from "@/skins/workbench/WorkbenchLanes.vue";
import { useWorkbenchI18n } from "@/skins/workbench/i18n";
import { histUserOpen, NARROW_WIDTH } from "@/skins/workbench/layoutState";

const emit = defineEmits<{ commit: []; discard: []; action: [LayoutAction] }>();

const LAYOUT_KEY = "gitstream-layout-workbench";

// Начальные ширины боковых колонок — от ширины окна, чтобы трём дорожкам
// хватало места и на ноутбучном экране (1280: ~230 px на дорожку).
const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

const sizes = usePanelResize(LAYOUT_KEY, {
  navWidth: { initial: clamp(vw * 0.14, 170, 230), min: 150, axis: "x" },
  histWidth: { initial: clamp(vw * 0.22, 280, 400), min: 240, axis: "x", invert: true },
  topHeight: { initial: null, min: 180, axis: "y" },
  reposHeight: { initial: null, min: 60, axis: "y" },
  detailsWidth: { initial: null, min: 200, axis: "x" },
});

const topEl = ref<HTMLElement | null>(null);
const reposEl = ref<HTMLElement | null>(null);
const detailsEl = ref<HTMLElement | null>(null);

const { selectedCommit, commits } = useLog();
const { files } = useFiles();
const { repoPath } = useRepo();
const { t } = useWorkbenchI18n();

const isWorktree = computed(
  () => !selectedCommit.value || selectedCommit.value === "__worktree__",
);
const selectedShort = computed(() => {
  const oid = selectedCommit.value;
  if (!oid || oid === "__worktree__") return "";
  return commits.value.find((c) => c.oid === oid)?.short_oid ?? oid.slice(0, 7);
});

function toWorktree() {
  selectedCommit.value = "__worktree__";
}

// --- История: на узком окне по умолчанию свёрнута в рейку ---
// Граф (слот) остаётся смонтированным и прячется через v-show.
const winWidth = ref(vw);
function onWinResize() {
  winWidth.value = window.innerWidth;
}
const narrow = computed(() => winWidth.value < NARROW_WIDTH);
const histOpen = computed(() => histUserOpen.value ?? !narrow.value);
function setHist(open: boolean) {
  histUserOpen.value = open;
}

// Запрос коммита (Ctrl+K, Commit в тулбаре, двойной клик по Working Tree):
// на рабочей копии вместо диалога — фокус в форму дорожки «Коммит». Диалог
// подобрал бы файлы сам (снял бы stage с «Подготовлено» ради выделенного),
// а дорожка коммитит ровно индекс. В режиме исторического коммита дорожек не
// видно — пусть App откроет обычный диалог.
const lanesRef = ref<InstanceType<typeof WorkbenchLanes> | null>(null);
const hooks = inject(LAYOUT_HOOKS, null);
function onCommitRequest(): boolean {
  if (!isWorktree.value || !repoPath.value || !lanesRef.value) return false;
  lanesRef.value.focusCommit();
  return true;
}
onMounted(() => {
  hooks?.setCommitHandler(onCommitRequest);
  window.addEventListener("resize", onWinResize);
  onWinResize();
});
onUnmounted(() => {
  hooks?.setCommitHandler(null);
  window.removeEventListener("resize", onWinResize);
});

// Верстак открывается на рабочей копии: когда после открытия репозитория
// (старт приложения или смена репо) лог сам выбирает HEAD (первую строку),
// переключаемся на «Рабочую копию». Флаг «взводится» только открытием репо и
// снимается любым следующим выбором — поэтому не трогает:
//  - сброс после checkout (App выставляет null, чтобы показать HEAD новой ветки);
//  - выбор после reset/rebase, переход к коммиту из Blame/File History;
//  - пресеты/клики по графу и горячие клавиши (они работают с selectedCommit
//    и selectedFile так же, как в classic).
// Смена репо сама сбрасывает selectedCommit в null (App.onRepoOpened), поэтому
// отдельная реакция на null не нужна.
let autoWorktree = !selectedCommit.value;
watch(repoPath, (path) => {
  autoWorktree = !!path;
});
watch(selectedCommit, (oid) => {
  if (!oid || !autoWorktree) return;
  autoWorktree = false;
  if (oid !== "__worktree__" && oid === commits.value[0]?.oid) toWorktree();
});
</script>

<template>
  <div class="app-body layout-workbench">
    <!-- Навигатор: лежит прямо на столе -->
    <aside class="wb-nav" :style="{ width: sizes.px('navWidth') }">
      <div ref="reposEl" class="wb-nav-repos" :style="sizes.flexBox('reposHeight')">
        <slot name="repos" />
      </div>
      <div class="resize-handle-h wb-handle" @mousedown="sizes.start($event, 'reposHeight', reposEl)" />
      <div class="wb-nav-branches">
        <slot name="branches" />
      </div>
    </aside>

    <div class="resize-handle-v wb-handle" @mousedown="sizes.start($event, 'navWidth')" />

    <!-- Центр: дорожки (или коммит) + diff -->
    <main class="wb-center">
      <div ref="topEl" class="wb-top" :style="sizes.flexBox('topHeight')">
        <WorkbenchLanes ref="lanesRef" v-show="isWorktree" @action="emit('action', $event)" />

        <div v-show="!isWorktree" class="wb-commit-view">
          <div class="wb-commit-bar">
            <span class="wb-commit-crumb">
              {{ t.commitView }} <code>{{ selectedShort }}</code>
            </span>
            <button type="button" class="wb-back" @click="toWorktree">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8H3M7 4L3 8l4 4" /></svg>
              {{ t.toWorktree }}
              <span v-if="files.length" class="wb-back-n">{{ files.length }} {{ t.changedN }}</span>
            </button>
          </div>
          <div class="wb-commit-papers">
            <div ref="detailsEl" class="wb-paper wb-details-paper" :style="sizes.flexBox('detailsWidth')">
              <slot name="details" />
            </div>
            <div class="resize-handle-v wb-handle" @mousedown="sizes.start($event, 'detailsWidth', detailsEl)" />
            <div class="wb-paper wb-files-paper">
              <slot name="files" />
            </div>
          </div>
        </div>
      </div>

      <div class="resize-handle-h wb-handle" @mousedown="sizes.start($event, 'topHeight', topEl)" />

      <div class="wb-paper wb-diff-paper">
        <slot name="diff" />
      </div>
    </main>

    <div v-show="histOpen" class="resize-handle-v wb-handle" @mousedown="sizes.start($event, 'histWidth')" />

    <!-- История свёрнута: рейка справа, клик — развернуть -->
    <button
      v-if="!histOpen"
      type="button"
      class="wb-hist-rail"
      :title="t.showHistory"
      :aria-label="t.showHistory"
      aria-expanded="false"
      @click="setHist(true)"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="5" cy="3.5" r="1.6" /><circle cx="5" cy="12.5" r="1.6" /><circle cx="11" cy="7" r="1.6" />
        <path d="M5 5.1v5.8M11 8.6c0 2-2 2.4-4.6 3.4" />
      </svg>
      <span class="wb-hist-rail-l">{{ t.history }}</span>
    </button>

    <!-- История: узкий лист с lane-графом -->
    <aside
      v-show="histOpen"
      class="wb-paper wb-hist"
      :style="{ width: sizes.px('histWidth') }"
    >
      <button
        type="button"
        class="wb-hist-hide"
        :title="t.hideHistory"
        :aria-label="t.hideHistory"
        aria-expanded="true"
        @click="setHist(false)"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l4 4-4 4M9 4l4 4-4 4" /></svg>
      </button>
      <slot name="graph" />
    </aside>
  </div>
</template>

<style scoped>
.app-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 2px 12px 6px;
}

.wb-nav {
  min-width: 150px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  flex-shrink: 0;
}
.wb-nav-repos {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.wb-nav-branches {
  flex: 2;
  min-height: 0;
  overflow: hidden;
}

.wb-center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.wb-top {
  /* Контейнер для компактных режимов дорожек (WorkbenchLanes.vue): по
     ширине и по высоте. Размер .wb-top задаёт раскладка, а не содержимое. */
  container: wb-top / size;
  flex: 1 1 48%;
  min-height: 180px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.wb-top > * {
  flex: 1;
  min-height: 0;
}

.wb-commit-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.wb-commit-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 2px 6px;
  flex: none;
}
.wb-commit-crumb {
  font: 600 13px var(--wb-font-display, var(--font-sans));
  color: var(--text-secondary);
  white-space: nowrap;
}
.wb-commit-crumb code {
  font: 500 12px var(--font-mono);
  color: var(--accent);
  margin-left: 4px;
}
.wb-back {
  margin-left: auto;
  height: 26px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border: 1px solid var(--wb-rule-strong, var(--border));
  border-radius: 5px;
  background: var(--wb-paper, var(--bg-primary));
  color: var(--text-primary);
  font: 500 12px var(--font-sans);
  white-space: nowrap;
}
.wb-back:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.wb-back:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.wb-back svg {
  width: 13px;
  height: 13px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.wb-back-n {
  font: 500 11px var(--font-mono);
  color: var(--text-muted);
}
.wb-commit-papers {
  flex: 1;
  min-height: 0;
  display: flex;
}
.wb-details-paper {
  flex: 1 1 50%;
  min-width: 200px;
  overflow: hidden;
}
.wb-files-paper {
  flex: 1 1 50%;
  min-width: 200px;
  overflow: hidden;
}

/* Узкий центр (окно ~1024 с развёрнутой Историей): шапке списка файлов
   (фильтр + тогглы состояний) нужно больше места, чем деталям. */
@container wb-top (max-width: 640px) {
  .wb-details-paper {
    flex: 1 1 40%;
  }
  .wb-files-paper {
    flex: 1 1 60%;
    min-width: 280px;
  }
}

.wb-diff-paper {
  flex: 1 1 52%;
  min-height: 120px;
  overflow: hidden;
}

.wb-hist {
  position: relative;
  min-width: 240px;
  flex-shrink: 0;
  overflow: hidden;
}
.wb-hist-hide {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
}
.wb-hist-hide:hover {
  border-color: var(--wb-rule-strong, var(--border));
  color: var(--accent);
}
.wb-hist-rail {
  flex: none;
  width: 34px;
  margin-left: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border: 1px solid var(--wb-rule, var(--border));
  border-radius: 6px;
  background: var(--wb-paper, var(--bg-primary));
  box-shadow: var(--wb-shadow, none);
  color: var(--text-secondary);
}
.wb-hist-rail:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.wb-hist-rail-l {
  writing-mode: vertical-rl;
  font: 600 12px var(--wb-font-display, var(--font-sans));
  letter-spacing: 0.02em;
}
.wb-hist-hide svg,
.wb-hist-rail svg {
  width: 14px;
  height: 14px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.wb-hist-hide:focus-visible,
.wb-hist-rail:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Ручки — «прорези» между листами (рисует workbench.css) */
.wb-handle.resize-handle-v {
  width: 10px;
}
.wb-handle.resize-handle-h {
  height: 10px;
}
</style>
