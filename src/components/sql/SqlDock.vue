<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { dockKey, isSqlTabInspecting, type SqlWorkspaceState } from "@/composables/useSqlWorkspace";
import { allGroups, closePanel, dockPanel, groups, initialDock, isTool, locate, moveNavigatorToSources, saveDock, showPanel, tools, type Edge, type Group, type Split } from "@/utils/sqlDock";
import MailIcon from "@/components/mail/MailIcon.vue";
import LoadingSpinner from "@/components/LoadingSpinner.vue";
import { position, project } from "./sqlDockGeometry";
import { useSqlDockDrag } from "./useSqlDockDrag";

const props = defineProps<{ view: SqlWorkspaceState; source: string; focusEditor?: boolean; canClose?: (id: string) => boolean }>();
const emit = defineEmits<{ create: [group?: string]; close: [id: string]; select: [id: string] }>();
const { i18n } = useI18n();
const t = computed(() => i18n.value.sql);
const view = props.view;
const areas = ["main", "side"] as const;
const maximizedId = ref<string>();
const focusedTableGroup = computed(() => {
  if (!props.focusEditor) return;
  const group = locate(view.dock, view.current);
  if (group && groups(view.dock.main).includes(group)) return group;
});
const maximizedGroup = computed(() => focusedTableGroup.value
  ?? (maximizedId.value ? allGroups(view.dock).find(group => group.id === maximizedId.value) : undefined));
const layout = computed(() => ({ main: project(view.dock.main), side: project(view.dock.side) }));
const fullRect = { left: 0, top: 0, width: 100, height: 100 };
function panelRect(group: Group, rect: typeof fullRect) {
  return maximizedGroup.value === group ? fullRect : rect;
}
const maximizedLabel = computed(() => maximizedGroup.value ? i18n.value.sqlConsole.restore : i18n.value.sqlConsole.maximize);
function maximize(group: Group) {
  maximizedId.value = maximizedGroup.value ? undefined : group.id;
}
const labels = computed(() => new Map(view.tabs.map(tab => [tab.id, tab.name + (tab.transaction ? " ●" : "")])));
const busyTabs = computed(() => new Set(view.tabs.filter(tab => tab.pending || isSqlTabInspecting(tab, view)).map(tab => tab.id)));
const label = (id: string) => isTool(id) ? t.value[id === "rows" ? "results" : id] : labels.value.get(id) ?? "";
const menu = ref<{ x: number; y: number; tab?: string } | null>(null);
const menuElement = useMenuPosition(menu);
const { drag, resizing, startDrag, resize } = useSqlDockDrag(move);
const edges = ["left", "right", "top", "bottom"] as const;
const otherGroups = computed(() => allGroups(view.dock).filter(g => !g.tabs.includes(menu.value?.tab ?? "")));

watch(() => allGroups(view.dock).map(g => g.active + label(g.active)).join("|"), () => {
  for (const { active } of allGroups(view.dock)) {
    document.getElementById("sql-tab-" + active)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}, { flush: "post" });

watch(() => resizing.value ? null : saveDock(view.dock, view.current), value => {
  if (value) {
    try { localStorage.setItem(dockKey(props.source), value); } catch { /* Session only. */ }
  }
});

function scrollTabs(event: WheelEvent) {
  const strip = event.currentTarget as HTMLElement;
  if (!event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
  event.preventDefault();
  strip.scrollLeft += event.deltaY;
}

function focusTab(id: string) {
  nextTick(() => {
    const button = document.getElementById("sql-tab-" + id);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}

function select(id: string) {
  if (maximizedGroup.value && !maximizedGroup.value.tabs.includes(id)) maximizedId.value = undefined;
  showPanel(view.dock, id);
  selectEditor(id);
  emit("select", id);
  menu.value = null;
  focusTab(id);
}

function selectEditor(id: string) {
  if (!isTool(id)) view.current = id;
}

function move(id: string, target: string, edge: Edge, index?: number) {
  dockPanel(view.dock, id, target, edge, index);
  select(id);
}

function close(id: string) {
  menu.value = null;
  const source = locate(view.dock, id);
  if (!source) return;
  if (props.canClose && !props.canClose(id)) return;
  emit("close", id);
  closePanel(view.dock, id);
  const remaining = allGroups(view.dock);
  if (id === view.current) {
    const next = [source.active, ...remaining.map(g => g.active), ...remaining.flatMap(g => g.tabs)]
      .find(key => key !== id && !isTool(key));
    if (next) view.current = next;
  }
  const next = source.tabs.length ? source.active : remaining[0]?.active;
  if (next) focusTab(next);
  else document.getElementById("sql-tabs-menu")?.focus();
}

function reset() {
  const editors = view.tabs.filter(tab => locate(view.dock, tab.id)).map(tab => tab.id);
  const closed = view.dock.closed.filter(item => !isTool(item.id));
  maximizedId.value = undefined;
  view.dock = moveNavigatorToSources(initialDock(editors, view.current));
  view.dock.closed = closed;
  menu.value = null;
  if (!editors.length) emit("create");
}

function openMenu(event: MouseEvent, tab?: string) {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  menu.value = tab ? { tab, x: event.clientX || bounds.left, y: event.clientY || bounds.bottom }
    : { x: bounds.right - 328, y: bounds.bottom + 3 };
  nextTick(() => menuElement.value?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
}

function menuKey(e: KeyboardEvent) {
  if (e.key === "Escape" || e.key === "Tab") {
    const id = menu.value?.tab;
    menu.value = null;
    if (id) focusTab(id);
    else document.getElementById("sql-tabs-menu")?.focus();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  const buttons = Array.from(menuElement.value!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
}

function onKey(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.code !== "KeyT" || e.defaultPrevented
    || document.querySelector(".modal-overlay, .fc-overlay, .ctx-menu, .dropdown-menu")) return;
  e.preventDefault();
  if (view.dock.closed.length) select(view.dock.closed[0].id);
}
onMounted(() => window.addEventListener("keydown", onKey));
onUnmounted(() => window.removeEventListener("keydown", onKey));

function tabKey(e: KeyboardEvent, group: Group, id: string) {
  const { tabs } = group;
  const delta = e.key === "ArrowRight" ? 1 : -1;
  if (e.key === "Delete") close(id);
  else if (e.key === "Home") select(tabs[0]);
  else if (e.key === "End") select(tabs[tabs.length - 1]);
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const at = tabs.indexOf(id);
    if (e.shiftKey && (e.ctrlKey || e.metaKey)) move(id, group.id, "center", Math.max(0, at + (delta === 1 ? 2 : -1)));
    else select(tabs[(at + delta + tabs.length) % tabs.length]);
  } else return;
  e.preventDefault();
}

function resizeKey(e: KeyboardEvent, node: Split) {
  const keys = node.axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (!keys.includes(e.key)) return;
  e.preventDefault();
  node.ratio = Math.max(.1, Math.min(.9, node.ratio + (keys[0] === e.key ? -.05 : .05)));
}

defineExpose({ openMenu });
</script>

<template>
  <Teleport v-for="area in areas" :key="area" to="#sql-navigator" :disabled="area === 'main'" defer>
    <div class="sql-dock" :class="{ 'sql-side': area === 'side', 'is-dragging': drag || resizing, 'side-maximized': area === 'side' && maximizedGroup, 'side-empty': area === 'side' && !view.dock.side }">
      <div v-if="!layout[area].leaves.length" class="sql-empty" :data-sql-group="area">
        <template v-if="area === 'main'">
          <button class="toolbar-btn" @click="emit('create')"><MailIcon name="plus" />{{ t.newQuery }}</button>
          <button v-if="view.dock.closed.length" class="toolbar-btn" @click="select(view.dock.closed[0].id)">
            <MailIcon name="history" />{{ t.reopen }}
          </button>
          <button class="toolbar-btn" @click="reset">{{ t.resetLayout }}</button>
        </template>
      </div>
      <div v-for="{ group, rect } in layout[area].leaves" v-show="!maximizedGroup || group === maximizedGroup" :key="group.id" class="sql-dock-head panel-title-bar"
        :style="{ left: panelRect(group, rect).left + '%', top: panelRect(group, rect).top + '%', width: panelRect(group, rect).width + '%' }" :data-sql-group="group.id">
        <div class="panel-tabs sql-dock-strip" role="tablist" :aria-label="t.tabs"
          @wheel="scrollTabs" @dblclick.self="emit('create', group.id)">
          <div v-for="id in group.tabs" :key="id" class="panel-tab sql-tab"
            :class="{ active: group.active === id, moving: drag?.id === id }"
            @pointerdown="!maximizedGroup && startDrag($event, id)" @click="select(id)"
            @contextmenu.prevent="openMenu($event, id)" @auxclick.middle.prevent="close(id)">
            <button :id="'sql-tab-' + id" role="tab" :title="label(id)" :aria-selected="group.active === id"
              :aria-controls="'sql-panel-' + id" :tabindex="group.active === id ? 0 : -1"
              @keydown="tabKey($event, group, id)">
              <LoadingSpinner v-if="busyTabs.has(id)" :label="t.running" />
              <MailIcon v-else-if="!isTool(id)" name="terminal" class="query-tab-icon" :size="13" />{{ label(id) }}
            </button>
            <button class="sql-close" tabindex="-1" :title="i18n.toast.close + ' ' + label(id)"
              :aria-label="i18n.toast.close + ' ' + label(id)" @pointerdown.stop @click.stop="close(id)"><MailIcon name="x" :size="13" /></button>
          </div>
        </div>
        <button v-if="group.tabs.some(id => !isTool(id))" class="toolbar-btn sql-add"
          :aria-label="t.newQuery" :title="t.newQuery" @click="emit('create', group.id)"><MailIcon name="plus" /></button>
        <template v-if="group.tabs.some(id => !isTool(id))">
          <span class="dock-head-spacer" />
          <button :id="group.active === view.current ? 'sql-tabs-menu' : undefined" class="toolbar-btn"
            :title="t.tabs" :aria-label="t.tabs" @click="openMenu($event)"><MailIcon name="down" /></button>
          <button v-if="area === 'main' && !focusedTableGroup" class="toolbar-btn" :aria-pressed="!!maximizedGroup" :title="maximizedLabel" :aria-label="maximizedLabel"
            @click="maximize(group)"><MailIcon :name="maximizedGroup ? 'restore' : 'expand'" /></button>
        </template>
        <slot name="actions" :id="group.active" />
      </div>
      <div v-for="{ id, group, rect } in layout[area].panels" v-show="group.active === id && (!maximizedGroup || group === maximizedGroup)" :key="id"
        :id="'sql-panel-' + id" role="tabpanel" :aria-labelledby="'sql-tab-' + id"
        class="sql-dock-body" :data-sql-group="group.id" :style="{ ...position(panelRect(group, rect)), height: 'calc(' + panelRect(group, rect).height + '% - var(--tabs-height))' }"
        @focusin="selectEditor(id)" @pointerdown.capture="selectEditor(id)">
        <slot :id="id" />
      </div>
      <div v-for="sash in layout[area].sashes" v-show="!maximizedGroup" :key="sash.node.id" class="sql-sash"
        :class="[sash.node.axis, { resizing: resizing === sash.node }]" :style="position(sash.line)"
        role="separator" tabindex="0" :aria-label="t.resize" :aria-valuenow="Math.round(sash.node.ratio * 100)"
        :aria-orientation="sash.node.axis === 'x' ? 'vertical' : 'horizontal'"
        @pointerdown.prevent="resize($event, sash)" @dblclick="sash.node.ratio = .5" @keydown="resizeKey($event, sash.node)" />
    </div>
  </Teleport>

  <Teleport to="body">
    <template v-if="drag">
      <div v-if="drag.drop" class="sql-drop" :class="{ line: drag.drop.index != null }" :style="position(drag.drop.preview, 'px')" />
      <div class="sql-drag-label" :style="{ left: drag.x + 12 + 'px', top: drag.y + 14 + 'px' }">{{ label(drag.id) }}</div>
    </template>
    <template v-if="menu">
      <div class="ctx-backdrop" @pointerdown="menu = null" @contextmenu.prevent="menu = null" />
      <div ref="menuElement" class="ctx-menu sql-menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
        @keydown.stop="menuKey" @contextmenu.prevent>
        <template v-if="menu.tab">
          <button class="ctx-item" @click="close(menu.tab)">{{ i18n.toast.close }}</button>
          <template v-if="locate(view.dock, menu.tab)!.tabs.length > 1">
            <button v-for="edge in edges" :key="edge" class="ctx-item"
              @click="move(menu.tab, locate(view.dock, menu.tab)!.id, edge)">{{ t.split[edge] }}</button>
          </template>
          <button v-for="g in otherGroups" :key="g.id" class="ctx-item"
            @click="move(menu.tab, g.id, 'center')">{{ t.moveTo }} «{{ label(g.active) }}»</button>
        </template>
        <template v-else>
          <button class="ctx-item" @click="menu = null; emit('create')"><MailIcon name="plus" />{{ t.newQuery }}</button>
          <div class="ctx-separator" />
          <button v-for="id in [...tools.filter(id => id !== 'objects'), ...labels.keys()]" :key="id" class="ctx-item" :title="label(id)"
            @click="select(id)">
            <MailIcon v-if="locate(view.dock, id)" name="check" /><span v-else class="sql-spacer" />
            <span class="sql-menu-label">{{ label(id) }}</span>
          </button>
        </template>
        <div class="ctx-separator" />
        <button class="ctx-item ctx-item--keyed" :disabled="!view.dock.closed.length" @click="select(view.dock.closed[0].id)">
          {{ t.reopen }}<span class="ctx-hotkey">Ctrl+Shift+T</span>
        </button>
        <button class="ctx-item" @click="reset">{{ t.resetLayout }}</button>
      </div>
    </template>
  </Teleport>
</template>

<style scoped src="@/styles/context-menu.css"></style>
<style scoped>
.sql-dock {
  --tabs-height: 31px;
  position: relative;
  min-height: 0;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--text-primary);
  background: var(--bg-primary);
  font-size: var(--font-size-sm);
}
.sql-side { height: 100%; width: 100%; background: var(--bg-secondary); }
.sql-dock.is-dragging { user-select: none; }
.sql-dock .sql-dock-head {
  position: absolute;
  height: var(--tabs-height);
  min-width: 0;
  overflow: hidden;
  padding: 0 5px;
  gap: 4px;
}
.sql-dock-strip {
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.sql-dock-strip::-webkit-scrollbar { display: none; }
.sql-tab { flex-shrink: 0; gap: 4px; touch-action: none; }
.sql-tab button:first-child {
  min-width: 0;
  max-width: 20ch;
  height: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font: inherit;
  color: inherit;
  cursor: grab;
}
.sql-tab.moving { opacity: .42; }
.sql-tab.moving button { cursor: grabbing; }
.sql-close {
  display: grid;
  place-items: center;
  height: 17px;
  width: 17px;
  border-radius: 4px;
  color: var(--text-secondary);
  opacity: 0;
}
.sql-tab:is(.active, :hover, :focus-within) .sql-close { opacity: .75; }
.sql-tab .sql-close:hover { opacity: 1; background: var(--bg-active); color: var(--text-primary); }
.sql-dock button:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.sql-dock-body {
  position: absolute;
  display: flex;
  flex-direction: column;
  margin-top: var(--tabs-height);
  box-sizing: border-box;
  overflow: hidden;
}
.sql-dock-head { z-index: 1; }
.sql-empty { height: 100%; display: grid; align-content: center; justify-items: center; gap: 8px; }
.sql-sash { position: absolute; z-index: 3; touch-action: none; outline: none; }
.sql-sash.x { padding: 0 3px; transform: translateX(-50%); cursor: col-resize; }
.sql-sash.y { padding: 3px 0; transform: translateY(-50%); cursor: row-resize; }
.sql-sash::after { content: ""; display: block; position: absolute; background: var(--border); }
.sql-sash.x::after { inset: 0 3px 0 2px; }
.sql-sash.y::after { inset: 2px 0 3px; }
.sql-sash:is(:hover, :focus-visible, .resizing)::after { inset: 1px; background: var(--accent); }
.sql-drop, .sql-drag-label { position: fixed; z-index: 1100; pointer-events: none; }
.sql-drop { background: color-mix(in srgb, var(--accent) 18%, transparent); box-shadow: inset 0 0 0 1px var(--accent); }
.sql-drop.line { background: var(--accent); }
.sql-drag-label {
  background: var(--bg-surface);
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  padding: 5px 10px;
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  max-width: 32ch;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.sql-menu { max-height: calc(100vh - 12px); width: min(328px, 95vw); overflow: auto; }
.sql-menu .ctx-item { display: flex; align-items: center; gap: 8px; }
.sql-menu .ctx-item:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.sql-menu-label { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.sql-spacer { width: 16px; }
.sql-menu .ctx-separator { margin-block: 4px; }
.query-tab-icon { margin-inline-end: 4px; color: var(--accent); vertical-align: middle; }
.dock-head-spacer { flex: 1 0 0; }
</style>
