<script setup lang="ts">
// Раскладка скина Focus — «минимум хрома, палитра прежде всего»:
//   рейка 52px | выдвижной навигатор (Repositories + Branches) | граф | инспектор
//   (Details + Files); diff — лист, выезжающий снизу в центральной колонке.
// Командная палитра (Ctrl+P) и кнопки тулбара (поле палитры, Commit) — свои
// элементы скина (src/skins/focus). Панели приходят слотами из App.vue
// (src/layouts/README.md); каждый слот рендерится ровно один раз и всегда.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import type { LayoutAction } from "./index";
import { usePanelResize } from "./usePanelResize";
import { useFiles } from "@/composables/useFiles";
import { useSqlSources } from "@/composables/useSqlSources";
import { useMail } from "@/composables/useMail";
import { useRepo } from "@/composables/useRepo";
import { useI18n } from "@/composables/useI18n";
import { logOpen } from "@/composables/useProgress";
import FocusRail from "@/skins/focus/FocusRail.vue";
import CommandPalette from "@/skins/focus/CommandPalette.vue";
import FxIcon from "@/skins/focus/FxIcon.vue";
import type { RailSection } from "@/skins/focus/types";
import { useFocusI18n } from "@/skins/focus/i18n";

const emit = defineEmits<{
  commit: [];
  discard: [];
  action: [action: LayoutAction];
}>();

const t = useFocusI18n();
const { i18n } = useI18n();
const { selectedFile } = useFiles();
const { repoPath } = useRepo();

// Размеры и состояние (открыт ли навигатор, свёрнут ли лист) — в одном
// объекте localStorage. Флаги хранятся числами 0/1.
const sizes = usePanelResize("gitstream-layout-focus", {
  drawerWidth: { initial: 264, min: 190, axis: "x" },
  reposHeight: { initial: null, min: 60, axis: "y" },
  inspectorWidth: { initial: 344, min: 240, axis: "x", invert: true },
  detailsHeight: { initial: null, min: 80, axis: "y" },
  sheetHeight: { initial: 340, min: 140, axis: "y", invert: true },
  drawerOpen: { initial: 1, min: 0, axis: "x" },
  sheetCollapsed: { initial: 0, min: 0, axis: "y" },
});

const reposEl = ref<HTMLElement | null>(null);
const detailsEl = ref<HTMLElement | null>(null);
const branchesEl = ref<HTMLElement | null>(null);
const centerEl = ref<HTMLElement | null>(null);
const filesEl = ref<HTMLElement | null>(null);
const paletteRef = ref<InstanceType<typeof CommandPalette> | null>(null);

// Пока тянем ручку — без анимаций ширины/высоты.
const resizing = ref(false);
function startResize(e: MouseEvent, key: Parameters<typeof sizes.start>[1], el?: HTMLElement | null) {
  resizing.value = true;
  const stop = () => {
    resizing.value = false;
    window.removeEventListener("mouseup", stop);
    clampSizes();
  };
  window.addEventListener("mouseup", stop);
  sizes.start(e, key, el);
}

// --- Навигатор ------------------------------------------------------------

const { mailActive } = useMail();
const { activeSql } = useSqlSources();
const sourceWorkspace = computed(() => mailActive.value || !!activeSql.value);
const drawerOpen = computed(() => sizes.values.drawerOpen !== 0);
const activeSection = ref<RailSection | null>(drawerOpen.value ? "repos" : null);

function setDrawer(open: boolean) {
  sizes.values.drawerOpen = open ? 1 : 0;
  sizes.save();
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Разделы BranchPanel в порядке шаблона: local, remote, remotes, tags, stashes.
const SECTION_INDEX: Record<Exclude<RailSection, "repos">, number> = {
  branches: 0,
  remotes: 2,
  tags: 3,
  stashes: 4,
};

function sectionTitle(sec: Exclude<RailSection, "repos">): string {
  const b = i18n.value.branches;
  return { branches: b.localBranches, remotes: b.remotes, tags: b.tags, stashes: b.stashes }[sec];
}

function flash(el: HTMLElement | null) {
  if (!el || reducedMotion() || typeof el.animate !== "function") return;
  const soft = getComputedStyle(document.documentElement).getPropertyValue("--fx-accent-soft-2").trim();
  if (!soft) return;
  el.animate([{ backgroundColor: soft }, { backgroundColor: "transparent" }], {
    duration: 900,
    easing: "ease-out",
  });
}

function findSection(sec: Exclude<RailSection, "repos">): HTMLElement | null {
  const root = branchesEl.value;
  if (!root) return null;
  const list = Array.from(root.querySelectorAll<HTMLElement>(".sections > .section"));
  const want = sectionTitle(sec).trim().toLowerCase();
  const byTitle = list.find(
    (s) => s.querySelector(".section-title")?.textContent?.trim().toLowerCase() === want,
  );
  return byTitle ?? list[SECTION_INDEX[sec]] ?? null;
}

async function revealSection(sec: RailSection) {
  await nextTick();
  if (sec === "repos") {
    flash(reposEl.value?.querySelector<HTMLElement>(".panel-title-bar") ?? reposEl.value);
    return;
  }
  const section = findSection(sec);
  if (!section) return;
  const header = section.querySelector<HTMLElement>(".section-header");
  // Свёрнутую секцию разворачиваем её же заголовком.
  if (header && !header.querySelector(".chevron.expanded")) {
    header.click();
    await nextTick();
  }
  const scroller = section.closest<HTMLElement>(".sections");
  if (scroller) {
    // Считаем вручную: scrollIntoView прокрутил бы и overflow:hidden-предков.
    const top =
      scroller.scrollTop + section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? "auto" : "smooth" });
  }
  flash(header);
}

function onRailSelect(sec: RailSection) {
  if (sourceWorkspace.value) {
    if (sec === "repos") toggleDrawer();
    return;
  }
  if (!drawerOpen.value) {
    setDrawer(true);
    activeSection.value = sec;
    void revealSection(sec);
  } else if (activeSection.value === sec) {
    setDrawer(false);
  } else {
    activeSection.value = sec;
    void revealSection(sec);
  }
}

function toggleDrawer() {
  const open = !drawerOpen.value;
  setDrawer(open);
  if (open && !activeSection.value) activeSection.value = "repos";
}

// --- Лист diff -------------------------------------------------------------

const sheetCollapsed = computed(() => sizes.values.sheetCollapsed !== 0);
// Содержимое листа: diff выбранного файла или окно Git output (вкладка в diff).
const hasSheetContent = computed(() => !!selectedFile.value || logOpen.value);
const sheetVisible = computed(() => hasSheetContent.value && !sheetCollapsed.value);

function setCollapsed(v: boolean) {
  sizes.values.sheetCollapsed = v ? 1 : 0;
  sizes.save();
}

// Пользовательский выбор файла (клик/клавиши в панели файлов, палитра)
// раскрывает лист. Автовыбор первого файла при смене коммита — нет: если
// пользователь свернул лист, он остаётся свёрнутым.
let lastFilesInteraction = 0;
function markFilesInteraction() {
  lastFilesInteraction = performance.now();
}

watch(selectedFile, (path, prev) => {
  if (path && path !== prev && performance.now() - lastFilesInteraction < 1000) {
    setCollapsed(false);
  }
});

// Окно Git output (Ctrl+O / ошибка git) — показываем лист.
watch(logOpen, (open) => {
  if (open) setCollapsed(false);
});

function onPaletteFile() {
  setCollapsed(false);
}

const peekLabel = computed(() => {
  if (selectedFile.value) {
    const p = selectedFile.value;
    return p.slice(p.lastIndexOf("/") + 1);
  }
  return t.value.sheet.output;
});

// Ограничиваем размеры доступным местом (usePanelResize знает только min).
function clampSizes() {
  const v = sizes.values;
  const center = centerEl.value;
  if (center && v.sheetHeight != null) {
    const max = Math.max(140, center.clientHeight - 96);
    if (v.sheetHeight > max) v.sheetHeight = max;
  }
  const maxSide = Math.max(240, Math.floor(window.innerWidth * 0.45));
  if (v.drawerWidth != null && v.drawerWidth > Math.min(520, maxSide)) v.drawerWidth = Math.min(520, maxSide);
  if (v.inspectorWidth != null && v.inspectorWidth > maxSide) v.inspectorWidth = maxSide;
}

// --- Клавиши ---------------------------------------------------------------

function isModalOpen(): boolean {
  return !!document.querySelector(".modal-overlay, .fc-overlay");
}

function onKeydown(e: KeyboardEvent) {
  if (e.defaultPrevented || (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
  // Ctrl+B — показать/скрыть навигатор.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyB") {
    if (isModalOpen()) return;
    e.preventDefault();
    if (!e.repeat) toggleDrawer();
  }
}

function openPalette() {
  paletteRef.value?.openPalette();
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("resize", clampSizes);
  clampSizes();
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("resize", clampSizes);
});

const paletteOpen = ref(false);
</script>

<template>
  <div class="app-body layout-focus" :class="{ 'fx-resizing': resizing }">
    <FocusRail
      :mail-active="sourceWorkspace"
      :open="drawerOpen"
      :active="sourceWorkspace ? 'repos' : activeSection"
      @select="onRailSelect"
      @palette="openPalette"
      @settings="emit('action', 'settings')"
    >
      <slot v-if="!drawerOpen" name="update" />
    </FocusRail>

    <!-- Выдвижной навигатор: Repositories + Branches -->
    <aside
      class="fx-drawer"
      :class="{ closed: !drawerOpen }"
      :style="{ width: drawerOpen ? sizes.px('drawerWidth') : '0px' }"
      :aria-label="t.drawer"
      :inert="!drawerOpen"
    >
      <div class="fx-drawer-in" :style="{ width: sizes.px('drawerWidth') }">
        <div ref="reposEl" class="fx-repos" :style="sizes.flexBox('reposHeight')">
          <slot name="repos" />
        </div>
        <div class="resize-handle-h" @mousedown="startResize($event, 'reposHeight', reposEl)" />
        <div ref="branchesEl" class="fx-branches">
          <slot name="branches" />
        </div>
        <slot v-if="drawerOpen" name="update" />
      </div>
    </aside>
    <div
      v-show="drawerOpen"
      class="resize-handle-v fx-drawer-handle"
      role="separator"
      aria-orientation="vertical"
      :aria-label="t.drawerResize"
      @mousedown="startResize($event, 'drawerWidth')"
    />

    <div v-if="$slots.workspace" class="fx-workspace">
      <slot name="workspace" />
    </div>
    <template v-else>
    <!-- Центр: граф + лист diff -->
    <section ref="centerEl" class="fx-center" :class="{ 'sheet-open': sheetVisible }">
      <div class="fx-graph">
        <slot name="graph" />
        <Transition name="fx-peek">
          <button
            v-if="hasSheetContent && sheetCollapsed"
            type="button"
            class="fx-peek"
            :title="t.sheet.expand"
            @click="setCollapsed(false)"
          >
            <FxIcon :name="selectedFile ? 'expand' : 'terminal'" :size="12" />
            <span class="fx-peek-txt">{{ peekLabel }}</span>
            <span class="fx-peek-tag">{{ selectedFile ? t.sheet.peek : '' }}</span>
          </button>
        </Transition>
      </div>

      <div
        class="fx-sheet"
        :class="{ open: sheetVisible }"
        :style="{ height: sheetVisible ? sizes.px('sheetHeight') : '0px' }"
        role="region"
        :aria-label="t.sheet.region"
        :inert="!sheetVisible"
      >
        <div class="fx-grab" :title="t.sheet.resize" @mousedown.self="startResize($event, 'sheetHeight')">
          <span class="fx-grip" @mousedown="startResize($event, 'sheetHeight')" />
          <button
            type="button"
            class="fx-sheet-btn"
            :title="t.sheet.collapse"
            :aria-label="t.sheet.collapse"
            @click="setCollapsed(true)"
          >
            <FxIcon name="collapse" :size="14" />
          </button>
        </div>
        <div class="fx-sheet-body">
          <slot name="diff" />
        </div>
      </div>
    </section>

    <div
      class="resize-handle-v fx-insp-handle"
      role="separator"
      aria-orientation="vertical"
      :aria-label="t.inspectorResize"
      @mousedown="startResize($event, 'inspectorWidth')"
    />

    <!-- Инспектор: детали коммита + файлы -->
    <aside class="fx-insp" :style="{ width: sizes.px('inspectorWidth') }" :aria-label="t.inspector">
      <div ref="detailsEl" class="fx-details" :style="sizes.flexBox('detailsHeight')">
        <slot name="details" />
      </div>
      <div class="resize-handle-h" @mousedown="startResize($event, 'detailsHeight', detailsEl)" />
      <div
        ref="filesEl"
        class="fx-files"
        @pointerdown.capture="markFilesInteraction"
        @keydown.capture="markFilesInteraction"
      >
        <slot name="files" />
      </div>
    </aside>

    </template>

    <CommandPalette
      v-if="!sourceWorkspace"
      ref="paletteRef"
      v-model:open="paletteOpen"
      @action="emit('action', $event)"
      @file-selected="onPaletteFile"
    />

    <Teleport defer to=".toolbar-search">
      <button type="button" class="fx-cmdk" :title="t.cmdk" :disabled="sourceWorkspace" :aria-label="t.cmdk" aria-haspopup="dialog" aria-keyshortcuts="Control+P" @click="openPalette">
        <FxIcon name="search" :size="15" />
        <span class="fx-cmdk-txt">{{ t.cmdk }}</span>
        <span class="fx-kbds"><kbd>Ctrl</kbd><kbd>P</kbd></span>
      </button>
    </Teleport>
    <Teleport defer to=".git-actions">
      <button
        type="button"
        class="fx-commit-btn"
        :aria-label="t.commit"
        :title="t.commit"
        :disabled="sourceWorkspace || !repoPath"
        aria-keyshortcuts="Control+K"
        @click="emit('action', 'commit')"
      >
        <FxIcon name="commit" :size="15" />
        <span>{{ t.commit }}</span>
        <span class="fx-kbds"><kbd>Ctrl</kbd><kbd>K</kbd></span>
      </button>
    </Teleport>
  </div>
</template>

<style scoped>
.app-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-primary);
}

/* --- Навигатор --- */
.fx-drawer {
  flex: none;
  overflow: hidden;
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-subtle);
  transition: width 0.24s var(--fx-ease), border-color 0.24s;
}
.fx-drawer, .fx-drawer-in {
  max-width: max(190px, 45vw);
}
.fx-drawer.closed {
  border-right-color: transparent;
}
.fx-drawer-in {
  height: 100%;
  min-width: 190px;
  display: flex;
  flex-direction: column;
}
.fx-repos {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.fx-branches {
  flex: 2;
  min-height: 0;
  overflow: hidden;
}
/* Ручка ширины навигатора — его правая граница */
.fx-drawer-handle {
  margin-left: -1px;
}

/* --- Центр --- */
.fx-workspace {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.fx-center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-primary);
}
.fx-graph {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* Пилюля свёрнутого листа */
.fx-peek {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  max-width: calc(100% - 32px);
  padding: 0 12px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--fx-elev);
  color: var(--text-secondary);
  box-shadow: var(--fx-shadow-md);
  font: 12px var(--font-sans);
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s;
}
.fx-peek:hover {
  color: var(--text-primary);
  border-color: var(--fx-accent-line);
}
.fx-peek-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--font-mono);
}
.fx-peek-tag {
  color: var(--text-muted);
}
.fx-peek-tag:empty {
  display: none;
}
.fx-peek-enter-active,
.fx-peek-leave-active {
  transition: opacity 0.18s, transform 0.22s var(--fx-ease);
}
.fx-peek-enter-from,
.fx-peek-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}

/* Лист diff */
.fx-sheet {
  position: relative;
  z-index: 3;
  flex: none;
  max-height: calc(100% - 96px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--fx-elev);
  border-top: 1px solid transparent;
  border-radius: 12px 12px 0 0;
  box-shadow: none;
  transition: height 0.28s var(--fx-ease), box-shadow 0.28s, border-color 0.28s;
}
.fx-sheet.open {
  border-top-color: var(--border);
  box-shadow: var(--fx-sheet-shadow);
}
.fx-grab {
  position: relative;
  flex: none;
  height: 16px;
  display: grid;
  place-items: center;
  cursor: row-resize;
  background: var(--fx-elev);
}
.fx-grip {
  width: 38px;
  height: 4px;
  border-radius: 2px;
  background: var(--border);
  transition: background 0.12s;
}
.fx-grab:hover .fx-grip {
  background: var(--fx-accent-line);
}
.fx-sheet-btn {
  position: absolute;
  right: 8px;
  top: 1px;
  width: 26px;
  height: 14px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 5px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
}
.fx-sheet-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.fx-sheet-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* --- Инспектор --- */
.fx-insp-handle {
  margin-right: -1px;
}
.fx-insp {
  flex: none;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-primary);
}
.fx-details {
  flex: 2;
  min-height: 0;
  overflow: hidden;
}
.fx-files {
  flex: 3;
  min-height: 0;
  overflow: hidden;
}

/* Во время drag — без анимаций */
.fx-resizing .fx-drawer,
.fx-resizing .fx-sheet {
  transition: none;
}

/* --- Кнопки скина в общей панели --- */
.fx-cmdk {
  flex: 1;
  min-width: 160px;
  max-width: 480px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  margin: 0 12px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--fx-raised);
  color: var(--text-muted);
  font: 13px var(--font-sans);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.fx-cmdk:hover:not(:disabled) {
  border-color: var(--fx-accent-line);
  color: var(--text-secondary);
}
.fx-cmdk-txt {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fx-kbds {
  display: inline-flex;
  gap: 3px;
  flex: none;
}
.fx-kbds kbd {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  font: 500 10.5px/1 var(--font-mono);
  color: var(--text-muted);
  background: var(--fx-raised);
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 4px;
}

.fx-commit-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  margin-left: 8px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--fx-accent-btn);
  border-radius: 7px;
  background: var(--fx-accent-btn);
  color: var(--fx-accent-fg);
  font: 500 13px var(--font-sans);
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s, transform 0.08s;
}
.fx-commit-btn:hover:not(:disabled) {
  background: var(--fx-accent-btn-hover);
  border-color: var(--fx-accent-btn-hover);
}
.fx-commit-btn:active:not(:disabled) {
  transform: translateY(1px);
}
.fx-commit-btn .fx-kbds kbd {
  background: transparent;
  color: inherit;
  border-color: rgba(255, 255, 255, 0.38);
  opacity: 0.85;
}

@container toolbar (max-width: calc(1120px + 30em)) {
  .fx-cmdk { min-width: 30px; margin: 0 4px; }
  .fx-cmdk .fx-kbds, .fx-commit-btn .fx-kbds { display: none; }
}
@container toolbar (max-width: calc(960px + 30em)) {
  .fx-cmdk { justify-content: center; padding: 0; max-width: 30px; margin: 0; }
  .fx-cmdk-txt { display: none; }
}
@container toolbar (max-width: calc(750px + 20em)) {
  .fx-commit-btn { justify-content: center; padding: 0; width: 30px; margin: 0; }
  .fx-commit-btn span { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .fx-drawer,
  .fx-sheet,
  .fx-peek-enter-active,
  .fx-peek-leave-active {
    transition: none;
  }
}
</style>
