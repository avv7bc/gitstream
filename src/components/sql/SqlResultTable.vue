<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { Page } from "@/utils/sqlPage";
import { useI18n } from "@/composables/useI18n";
import { nullMarkers, visibleSqlRows, type CellFilter, type ResultColumns } from "@/utils/sqlRows";
import { editableRow, type TableData, type Row, type DataAction } from "@/utils/sqlData";
import { useMenuPosition } from "@/composables/useMenuPosition";
import SqlCellText from "./SqlCellText.vue";
import SqlValuePanel from "./SqlValuePanel.vue";
import MailIcon from "@/components/mail/MailIcon.vue";
import type { SqlRows } from "@/composables/useSqlSources";

const props = defineProps<{ result: SqlRows; structure?: boolean; related?:boolean; server?:Page; stream?:boolean; data?: TableData; source?: string; elapsed?: number }>();
const emit = defineEmits<{ related: [row:Row]; grid: []; all:[marker:string]; page:[page:Page]; export: [rows: SqlRows["rows"], marker: string, columns: string[]]; change: [action: DataAction, row?: Row] }>();
const { i18n } = useI18n();
const labels = computed(() => i18n.value.resultView);
const marker = ref<string>(nullMarkers[0]);
const viewer = ref<HTMLDialogElement>();
const fullValue = ref("");
function inspectCell(cell: string | null) {
  fullValue.value = cell ?? "NULL";
  viewer.value?.showModal();
}
const filter = ref("");
const sort = ref<{ index: number; descending: boolean } | null>(null);
const page = ref(0);
const pageSize = 100;
const searchOpen = ref(false);
const searchInput = ref<HTMLInputElement>();
const cellFilters = ref<CellFilter[]>([]);
const preferences = defineModel<ResultColumns>("columnView", { default: () => ({ signature: "", hidden: [] }) });
const signature = computed(() => JSON.stringify(props.result.columns.map(column => column.name)));
const hidden = computed({
  get: () => preferences.value.signature === signature.value ? preferences.value.hidden : [],
  set: (indices: number[]) => { preferences.value = { signature: signature.value, hidden: indices, pinned: pinned.value }; },
});
const pinned = computed({
  get: () => preferences.value.signature === signature.value ? preferences.value.pinned : undefined,
  set: (index: number | undefined) => { preferences.value = { signature: signature.value, hidden: hidden.value, pinned: index }; },
});
const columns = computed(() => props.result.columns.map((_, index) => index));
const shown = computed(() => {
  const indices = columns.value.filter(index => !hidden.value.includes(index));
  return pinned.value === undefined ? indices : [pinned.value, ...indices.filter(index => index !== pinned.value)];
});
const visible = computed(() => visibleSqlRows(props.result.rows, filter.value, sort.value, cellFilters.value));
const pageCount = computed(() => Math.max(1, Math.ceil(visible.value.length / pageSize)));
const pageRows = computed(() => visible.value.slice(page.value * pageSize, (page.value + 1) * pageSize));

const showValue = defineModel<boolean>("showValue", { default: true });
const rowOffset = computed(() => props.server ? props.server.index * props.server.size : page.value * pageSize);
const selectedRow = ref(0);
const selectedColumn = ref(shown.value[0] ?? 0);
const current = computed(() => pageRows.value[selectedRow.value]?.[selectedColumn.value]);
const hasValues = computed(() => !props.structure && !!pageRows.value.length);
const count = computed(() => labels.value.count.replace("{n}", String(visible.value.length))
  .replace("{total}", String(props.result.rows.length) + (props.result.truncated ? "+" : "")));
const selection = computed(() => "#" + (rowOffset.value + selectedRow.value + 1) + " · " + (props.result.columns[selectedColumn.value]?.name ?? ""));
const panelMode = ref<"record" | "value">("record");
const valueToggle = ref<HTMLButtonElement>();
const tableScroll = ref<HTMLElement>();

function closePanel() {
  showValue.value = false;
  valueToggle.value?.focus();
}

watch(pageRows, (rows, previous) => {
  const index = rows.indexOf(previous[selectedRow.value]);
  selectedRow.value = index < 0 ? 0 : index;
  if (selectedColumn.value >= props.result.columns.length) selectedColumn.value = 0;
});

type Menu = { kind: "columns" | "csv" | "column" | "cell"; x: number; y: number; index: number; value?: string | null };
const menu = ref<Menu | null>(null);
const menuElement = useMenuPosition(menu);
let menuAnchor: HTMLElement | null = null;

async function openMenu(kind: Menu["kind"], event: MouseEvent, index = 0, value?: string | null) {
  menuAnchor = event.currentTarget as HTMLElement;
  const bounds = menuAnchor.getBoundingClientRect();
  const context = event.type === "contextmenu" && (event.clientX !== 0 || event.clientY !== 0);
  menu.value = { kind, index, value, x: context ? event.clientX : bounds.left, y: context ? event.clientY : bounds.bottom + 3 };
  await nextTick();
  menuElement.value?.querySelector<HTMLElement>("button:not(:disabled), select")?.focus({ preventScroll: true });
}

function closeMenu(restore = false) {
  menu.value = null;
  if (restore) menuAnchor?.focus({ preventScroll: true });
  menuAnchor = null;
}

function moveMenuFocus(event: KeyboardEvent, step: number) {
  const items = [...(menuElement.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  if (!items.length || (event.target as HTMLElement).tagName === "SELECT") return;
  event.preventDefault();
  items[(items.indexOf(document.activeElement as HTMLButtonElement) + step + items.length) % items.length]?.focus();
}

async function toggleSearch() {
  searchOpen.value = !searchOpen.value;
  if (!searchOpen.value) return;
  await nextTick();
  searchInput.value?.focus();
}

function setExactFilter(index: number, value: string | null, exclude: boolean) {
  cellFilters.value = [...cellFilters.value.filter(entry => entry.index !== index), { index, value, exclude }];
  closeMenu(true);
}

function toggleColumn(index: number) {
  if (hidden.value.includes(index)) hidden.value = hidden.value.filter(i => i !== index);
  else if (shown.value.length > 1) {
    hidden.value = [...hidden.value, index];
    if (pinned.value === index) pinned.value = undefined;
    if (selectedColumn.value === index) selectedColumn.value = shown.value[0];
  }
}

function exportRows(all: boolean) {
  const indices = all ? columns.value : shown.value;
  const rows = all ? props.result.rows : visible.value;
  emit("export", rows.map(row => indices.map(index => row[index])), marker.value, indices.map(index => props.result.columns[index].name));
  closeMenu(true);
}

function showCell(cell: string | null) {
  panelMode.value = "value";
  showValue.value = true;
  if (props.structure) inspectCell(cell);
}

async function selectRecord(row: number) {
  selectedRow.value = row - 1;
  await nextTick();
  tableScroll.value?.querySelector("tr.selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function openCellMenu(event: MouseEvent, row: number, column: number, value: string | null) {
  if (props.structure) return;
  event.preventDefault();
  selectCell(row, column);
  void openMenu("cell", event, column, value);
}

function selectCell(row: number, column: number) {
  selectedRow.value = row;
  selectedColumn.value = column;
}

function navigate(event: KeyboardEvent) {
  if (props.structure || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const cell = event.currentTarget as HTMLTableCellElement;
  const row = cell.parentElement as HTMLTableRowElement;
  let next: Element | null | undefined;
  switch (event.key) {
    case "ArrowUp": next = row.previousElementSibling?.children[cell.cellIndex]; break;
    case "ArrowDown": next = row.nextElementSibling?.children[cell.cellIndex]; break;
    case "ArrowLeft": next = cell.previousElementSibling; break;
    case "ArrowRight": next = cell.nextElementSibling; break;
    case "Enter": showCell(current.value ?? null); break;
    default: return;
  }
  event.preventDefault();
  if (next instanceof HTMLElement && next.matches(".sql-cell")) next.focus();
}

const filters = ref<Record<string,string>>(Object.fromEntries(props.server?.filters.map(f=>[f.name,f.value]) ?? []));
const expanded = ref(!!props.server?.filters.length);
function applyFilters() {
  if (!props.server) return;
  emit("page",{...props.server,index:0,filters:Object.entries(filters.value).filter(([,v])=>v).map(([name,value])=>({name,value}))});
}
function sortBy(index: number, append: boolean, descending?: boolean) {
  if (props.server) {
    const name = props.result.columns[index].name;
    const prev = props.server.sort.find(s=>s.name===name);
    const order = append ? props.server.sort.slice() : [];
    if (descending !== undefined) order.push({ name, desc: descending });
    else if (!prev) order.push({name,desc:false});
    else if (!append) { if (!prev.desc) order.push({name,desc:true}); }
    else if (prev.desc) order.splice(order.indexOf(prev),1);
    else order[order.indexOf(prev)] = {name,desc:true};
    emit("page",{...props.server,index:0,sort:order});
    return;
  }
  sort.value = { index, descending: descending ?? (sort.value?.index === index && !sort.value.descending) };
  page.value = 0;
}

watch(() => props.result, () => {
  page.value = 0;
  filter.value = "";
  cellFilters.value = [];
  sort.value = null;
  closeMenu();
});
watch(shown, indices => {
  if (!indices.includes(selectedColumn.value)) selectedColumn.value = indices[0] ?? 0;
});
watch([filter, cellFilters], () => { page.value = 0; });
</script>

<template>
  <div class="sql-grid" @keydown.f7.prevent="hasValues && (showValue = !showValue)"
    @keydown.ctrl.f.prevent="(!searchOpen ? toggleSearch() : searchInput?.focus())">
    <div v-if="result.columns.length" class="sql-grid-actions">
      <template v-if="data">
        <button v-if="data.engine !== 'clickhouse'" class="btn btn-secondary grid-edit" @click="emit('grid')">{{ i18n.studio.inline }}</button>
        <button class="btn btn-secondary row-insert" @click="emit('change','insert')">{{ i18n.studio.insert }}</button>
        <button class="btn btn-secondary row-import" @click="emit('change','import')">{{ i18n.studio.import }}</button>
      </template>
      <span v-if="source && !structure" class="grid-source" :title="source">{{ source }}</span>
      <span class="actions-spacer" />
      <button v-if="server" class="toolbar-btn server-filters" :aria-pressed="expanded" @click="expanded=!expanded">{{ i18n.studio.filters }} · {{ server.filters.length }}</button>
      <button class="toolbar-btn grid-tool search-toggle" :aria-label="labels.search" :title="labels.search + ' (Ctrl+F)'"
        :aria-pressed="searchOpen" @click="toggleSearch"><MailIcon name="search" :size="15" /></button>
      <button v-if="!structure" class="toolbar-btn grid-tool columns-toggle" :title="labels.columns" :aria-label="labels.columns"
        :aria-expanded="menu?.kind === 'columns'" @click="openMenu('columns', $event)">
        <MailIcon name="sidebar" :size="15" /><span>{{ labels.columns }}</span>
      </button>
      <button v-if="!structure" class="toolbar-btn grid-tool csv-toggle" :title="i18n.sql.csv" :aria-label="i18n.sql.csv"
        :aria-expanded="menu?.kind === 'csv'" @click="openMenu('csv', $event)">
        <MailIcon name="fetch" :size="15" /><span>CSV</span><MailIcon name="down" />
      </button>
    </div>
    <div v-if="searchOpen || filter || cellFilters.length" class="grid-filter-bar">
      <input v-if="searchOpen || filter" ref="searchInput" v-model="filter" class="sql-field" :placeholder="labels.search" :aria-label="labels.search" />
      <button v-for="entry in cellFilters" :key="entry.index" class="filter-chip" :title="labels.removeFilter"
        @click="cellFilters = cellFilters.filter(f => f !== entry)">
        <span>{{ result.columns[entry.index].name }} {{ entry.exclude ? '≠' : '=' }} {{ entry.value === '' ? '∅' : entry.value ?? 'NULL' }}</span><MailIcon name="x" />
      </button>
      <button v-if="filter || cellFilters.length" class="toolbar-btn" @click="filter = ''; cellFilters = []">{{ labels.clear }}</button>
    </div>
    <div v-if="result.columns.length" class="sql-grid-body">
      <div ref="tableScroll" class="sql-grid-scroll" :tabindex="hasValues ? undefined : 0" :aria-label="i18n.sql.results">
        <table :class="{ 'pinned-table': pinned !== undefined }">
          <thead>
            <tr>
              <th scope="col">#<button v-if="expanded && server" class="apply-filters" @click="applyFilters">↵</button></th>
              <th v-if="data?.keys.length" scope="col" class="action-column" :aria-label="i18n.studio.actions" :title="i18n.studio.actions">
                <MailIcon name="settings" />
              </th>
              <th v-if="related" scope="col" class="action-column" :aria-label="i18n.second.related" :title="i18n.second.related">
                <span aria-hidden="true">↗</span>
              </th>
              <th v-for="index in shown" :key="index" scope="col" :class="{ pinned: index === pinned }"
                :aria-sort="sort?.index === index ? (sort.descending ? 'descending' : 'ascending') : undefined">
                <div class="column-heading">
                  <button class="column-sort" :title="server ? 'Shift + click · ORDER BY' : result.columns[index].dataType ?? undefined"
                    @click="sortBy(index,$event.shiftKey)">
                    <span v-if="index === pinned" class="pin-mark" aria-hidden="true">◆</span>
                    {{ result.columns[index].name }}
                    <template v-for="(key,n) in server?.sort" :key="key.name"><span v-if="key.name === result.columns[index].name">{{ n+1 }}{{ key.desc ? "↓" : "↑" }}</span></template>
                    <span v-if="sort?.index === index" aria-hidden="true">{{ sort.descending ? "↓" : "↑" }}</span>
                  </button>
                  <button v-if="!structure" class="column-menu-button"
                    :class="{ filtered: cellFilters.some(entry => entry.index === index) }"
                    :title="labels.columnMenu.replace('{name}', result.columns[index].name)"
                    :aria-label="labels.columnMenu.replace('{name}', result.columns[index].name)" @click="openMenu('column', $event, index)">
                    <MailIcon name="down" :size="12" />
                  </button>
                </div>
                <div v-if="server && expanded">
                  <input v-model="filters[result.columns[index].name]" class="sql-field filter-value" :aria-label="result.columns[index].name" @keydown.enter="applyFilters" />
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in pageRows" :key="index" :class="{ selected: hasValues && selectedRow === index }">
              <th scope="row">{{ rowOffset + index + 1 }}</th>
              <td v-if="data?.keys.length" class="row-edit">
                <template v-if="data && editableRow(data,row)">
                  <button :title="i18n.studio.update" :aria-label="i18n.studio.update" @click="emit('change','update',row)"><MailIcon name="pen" :size="13" /></button>
                  <button :title="i18n.studio.delete" :aria-label="i18n.studio.delete" @click="emit('change','delete',row)"><MailIcon name="trash" :size="13" /></button>
                </template>
              </td>
              <td v-if="related" class="row-edit"><button class="related-row" :title="i18n.second.related" :aria-label="i18n.second.related" @click="emit('related',row)">↗</button></td>
              <td v-for="column in shown" :key="column" :title="row[column]?.slice(0,512)"
                :class="{ 'sql-null': row[column] === null, 'sql-cell': !structure, pinned: column === pinned }"
                :tabindex="structure ? undefined : selectedRow === index && selectedColumn === column ? 0 : -1"
                @focus="selectCell(index, column)" @click="selectCell(index, column)"
                @keydown="navigate" @dblclick="showCell(row[column])"
                @contextmenu="openCellMenu($event, index, column, row[column])">
                <SqlCellText v-if="!structure" :column="result.columns[column].name" :value="row[column]" />
                <template v-else>{{ row[column] ?? "NULL" }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <SqlValuePanel v-if="hasValues && showValue" v-model:mode="panelMode"
        :columns="result.columns" :cells="pageRows[selectedRow]" :active-column="selectedColumn"
        :row="selectedRow + 1" :row-count="pageRows.length" :offset="rowOffset"
        @column="selectedColumn = $event" @row="selectRecord" @close="closePanel" />
    </div>
    <dialog ref="viewer" class="full-cell" @close="fullValue = ''">
      <button class="btn btn-secondary" @click="viewer?.close()">×</button>
      <pre>{{ fullValue }}</pre>
    </dialog>
    <footer class="sql-grid-footer">
      <span v-if="elapsed !== undefined && !structure" class="grid-duration"><MailIcon name="check" />{{ i18n.sql.duration.replace("{n}", String(elapsed)) }}</span>
      <span v-if="result.columns.length">{{ count }}</span>
      <span v-else-if="result.affected !== null">{{ i18n.sql.affected.replace("{n}", String(result.affected)) }}</span>
      <div v-if="server" class="sql-page">
        <select class="sql-field" :value="server.size" aria-label="LIMIT" @change="emit('page',{...server,index:0,size:Number(($event.target as HTMLSelectElement).value)})">
          <option v-for="size in [25,50,100]" :key="size" :value="size">{{ size }}</option>
        </select>
        <button class="btn btn-secondary" :disabled="!server.index" :aria-label="i18n.sql.previous" @click="emit('page',{...server,index:server.index-1})">‹</button>
        {{ server.index+1 }}
        <button class="btn btn-secondary server-next" :disabled="result.rows.length < server.size" :aria-label="i18n.sql.next" @click="emit('page',{...server,index:server.index+1})">›</button>
      </div>
      <div v-else-if="pageCount > 1" class="sql-page">
        <button class="btn btn-secondary" :disabled="page === 0" :aria-label="i18n.sql.previous" @click="page--">‹</button>
        {{ page + 1 }} / {{ pageCount }}
        <button class="btn btn-secondary" :disabled="page + 1 === pageCount" :aria-label="i18n.sql.next" @click="page++">›</button>
      </div>
      <span v-if="hasValues" class="selection-label" :title="selection">{{ selection }}</span>
      <button v-if="!structure && result.columns.length" ref="valueToggle" class="value-toggle" :aria-pressed="showValue" :disabled="!hasValues"
        :title="labels.view + ' (F7)'" aria-keyshortcuts="F7" @click="showValue = !showValue">
        <MailIcon name="sidebar" :size="14" />{{ labels.view }}
      </button>
    </footer>
    <Teleport v-if="menu" to="body">
      <div class="ctx-backdrop" @pointerdown="closeMenu()" @contextmenu.prevent="closeMenu()" />
      <div ref="menuElement" class="ctx-menu sql-result-menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
        @keydown.esc.stop.prevent="closeMenu(true)" @keydown.down="moveMenuFocus($event, 1)" @keydown.up="moveMenuFocus($event, -1)">
        <template v-if="menu.kind === 'columns'">
          <button v-for="index in columns" :key="index" class="ctx-item column-option" :aria-pressed="!hidden.includes(index)"
            :disabled="shown.length === 1 && shown[0] === index" @click="toggleColumn(index)">
            <MailIcon :name="hidden.includes(index) ? 'plus' : 'check'" /><span>{{ result.columns[index].name }}</span>
          </button>
          <div class="ctx-separator" />
          <button class="ctx-item" @click="hidden = []; closeMenu(true)">{{ labels.allColumns }}</button>
        </template>
        <template v-else-if="menu.kind === 'csv'">
          <button class="ctx-item" @click="exportRows(false)">{{ labels.csvVisible }}</button>
          <button class="ctx-item" @click="exportRows(true)">{{ labels.csvLoaded }}</button>
          <button v-if="stream" class="ctx-item stream" :title="i18n.studio.replay" @click="emit('all', marker); closeMenu(true)">{{ i18n.studio.fullCsv }}</button>
          <div class="ctx-separator" />
          <label class="csv-marker">{{ labels.nullMarker }}
            <select v-model="marker" class="sql-field"><option v-for="m in nullMarkers" :key="m" :value="m">{{ m }}</option></select>
          </label>
        </template>
        <template v-else>
          <template v-if="menu.kind === 'cell'">
            <button class="ctx-item" @click="setExactFilter(menu.index, menu.value ?? null, false)">{{ labels.only }}</button>
            <button class="ctx-item" @click="setExactFilter(menu.index, menu.value ?? null, true)">{{ labels.exclude }}</button>
            <div class="ctx-separator" />
          </template>
          <template v-else>
            <button class="ctx-item" @click="sortBy(menu.index, false, false); closeMenu(true)">{{ labels.ascending }}</button>
            <button class="ctx-item" @click="sortBy(menu.index, false, true); closeMenu(true)">{{ labels.descending }}</button>
            <div class="ctx-separator" />
          </template>
          <button class="ctx-item" @click="pinned = pinned === menu.index ? undefined : menu.index; closeMenu(true)">{{ pinned === menu.index ? labels.unpin : labels.pin }}</button>
          <button class="ctx-item" :disabled="shown.length < 2" @click="toggleColumn(menu.index); closeMenu()">{{ labels.hide }}</button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.filter-value { width:10em; margin-top:4px; }
.full-cell { max-width: 80vw; max-height: 75vh; color: inherit; background: var(--bg-primary, Canvas); }
.full-cell pre { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.full-cell button { float: right; position: sticky; top: 0; }
.sql-grid { container: sql-results / inline-size; min-width: 0; display: flex; flex-direction: column; min-height: 0; flex: 1; }
.sql-grid-actions, .sql-grid-footer { display: flex; align-items: center; gap: 6px; padding: 4px 8px; flex-wrap: wrap; background: var(--bg-secondary); }
.sql-grid-actions { border-bottom: 1px solid var(--border-subtle); }
.row-edit { width: 1%; }
.action-column, .row-edit { text-align: center; }
.row-edit button { padding: 2px 6px; color: var(--text-secondary); }
.row-edit button:hover { color: var(--accent); }
.actions-spacer { flex: 1; }
.grid-source, .selection-label { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-family: var(--font-mono); color: var(--text-secondary); font-size: var(--font-size-xs); }
.grid-source { max-width: 35%; }
.grid-tool, .grid-duration { display: inline-flex; gap: 5px; align-items: center; }
.grid-duration { color: var(--text-secondary); }
.grid-duration :deep(svg) { color: var(--green); }
.grid-filter-bar { display: flex; flex-wrap: wrap; align-items: center; padding: 4px 8px; gap: 5px; border-bottom: 1px solid var(--border-subtle); }
.grid-filter-bar input { min-width: min(100%, 12rem); max-width: 100%; }
.filter-chip { display: inline-flex; align-items: center; gap: 4px; max-width: min(13rem, 100%); background: var(--bg-active); color: var(--accent); padding: 3px 6px; border-radius: var(--radius); }
.filter-chip span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.selection-label { max-width: 25%; margin-left: auto; }
.selection-label + .value-toggle { margin-left: 0; }
.sql-grid-body { display: flex; flex: 1; min-height: 0; }
.sql-cell { cursor: cell; scroll-margin-top: var(--gr-row-h, 24px); }
.sql-cell[tabindex="0"] { background: var(--bg-active); outline: 1px solid var(--accent); outline-offset: -1px; }
.value-toggle { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; padding: 3px 6px; border-radius: 3px; }
.value-toggle:hover { background: var(--bg-hover); }
.value-toggle[aria-pressed="true"] { color: var(--accent); background: var(--bg-active); }
.sql-grid-scroll { min-width: 0; min-height: 0; flex: 1; overflow: auto; }
table { border-collapse: separate; border-spacing: 0; width: 100%; font-family: var(--font-mono); font-size: var(--font-size-sm); }
th, td { height: var(--gr-row-h, 24px); padding: 2px 8px; line-height: 1.25; white-space: nowrap; max-width: 450px; text-align: left; overflow: hidden; text-overflow: ellipsis; border-right: 1px solid var(--border-subtle); border-bottom: 1px solid var(--border-subtle); }
thead th { position: sticky; top: 0; z-index: 3; background: var(--bg-tertiary); font-weight: 600; }
th:first-child { width: 3.75rem; min-width: 3.75rem; max-width: 3.75rem; box-sizing: border-box; color: var(--text-secondary); text-align: right; }
th button { padding: 0; border: 0; font: inherit; color: inherit; background: transparent; }
th button:hover { color: var(--accent); }
.column-heading { min-width: 4.25rem; display: flex; align-items: center; justify-content: space-between; gap: 4px; }
.column-sort { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.column-menu-button { display: grid; place-items: center; flex: 0 0 1.15rem; min-height: 18px; color: var(--text-secondary); }
.column-menu-button:hover { background: var(--bg-hover); }
.pin-mark, .column-menu-button.filtered { color: var(--accent); }
.pinned-table tr > th:first-child { position: sticky; left: 0; z-index: 3; background: var(--bg-secondary); }
.pinned-table thead > tr > th:first-child { z-index: 5; background: var(--bg-tertiary); }
.pinned { position: sticky; left: 3.75rem; z-index: 2; background: var(--bg-primary); box-shadow: 1px 0 var(--border); }
thead .pinned { z-index: 4; }
tbody tr:nth-child(even) .pinned { background: var(--bg-secondary); }
tbody tr.selected, tbody tr.selected .pinned { background: color-mix(in srgb, var(--bg-active) 60%, var(--bg-primary)); }
tbody tr.selected .sql-cell[tabindex="0"] { background: var(--bg-active); }
.sql-result-menu { max-width: min(300px, calc(100vw - 8px)); max-height: min(400px, calc(100vh - 8px)); overflow: auto; }
.column-option { display: flex; align-items: center; gap: 7px; }
.column-option span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.csv-marker { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px 12px; font-size: var(--font-size-sm); color: var(--text-secondary); }
tbody tr:nth-child(even) { background: var(--bg-secondary); }
tbody tr:hover { background: var(--bg-hover); }
.sql-null { color: var(--text-secondary); font-style: italic; }
.sql-grid-footer { color: var(--text-secondary); border-top: 1px solid var(--border-subtle); font-size: var(--font-size-xs); min-height: var(--statusbar-height); }
.sql-page { display: flex; align-items: center; gap: 6px; margin-left: auto; }
@container sql-results (max-width: 620px) {
  .sql-grid-body { flex-direction: column; }
  .columns-toggle span, .selection-label { display: none; }
}
</style>
