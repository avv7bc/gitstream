<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Page } from "@/utils/sqlPage";
import { useI18n } from "@/composables/useI18n";
import { nullMarkers, visibleSqlRows } from "@/utils/sqlRows";
import { editableRow, type TableData, type Row, type DataAction } from "@/utils/sqlData";
import SqlValuePanel from "./SqlValuePanel.vue";
import MailIcon from "@/components/mail/MailIcon.vue";
import type { SqlRows } from "@/composables/useSqlSources";

const props = defineProps<{ result: SqlRows; structure?: boolean; related?:boolean; server?:Page; stream?:boolean; data?: TableData }>();
const emit = defineEmits<{ related: [row:Row]; grid: []; all:[marker:string]; page:[page:Page]; export: [rows: SqlRows["rows"], marker: string]; change: [action: DataAction, row?: Row] }>();
const { i18n } = useI18n();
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
const visible = computed(() => visibleSqlRows(props.result.rows, filter.value, sort.value));
const pageCount = computed(() => Math.max(1, Math.ceil(visible.value.length / pageSize)));
const pageRows = computed(() => visible.value.slice(page.value * pageSize, (page.value + 1) * pageSize));

const showValue = defineModel<boolean>("showValue", { default: true });
const rowOffset = computed(() => props.server ? props.server.index * props.server.size : page.value * pageSize);
const selectedRow = ref(0);
const selectedColumn = ref(0);
const current = computed(() => pageRows.value[selectedRow.value]?.[selectedColumn.value]);
const hasValues = computed(() => !props.structure && current.value !== undefined);
const valueToggle = ref<HTMLButtonElement>();

function closePanel() {
  showValue.value = false;
  valueToggle.value?.focus();
}

watch(pageRows, (rows, previous) => {
  const index = rows.indexOf(previous[selectedRow.value]);
  selectedRow.value = index < 0 ? 0 : index;
  if (selectedColumn.value >= props.result.columns.length) selectedColumn.value = 0;
});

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
    case "Enter": inspectCell(current.value ?? null); break;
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
function sortBy(index: number,append: boolean) {
  if (props.server) {
    const name = props.result.columns[index].name;
    const prev = props.server.sort.find(s=>s.name===name);
    const order = append ? props.server.sort.slice() : [];
    if (!prev) order.push({name,desc:false});
    else if (!append) { if (!prev.desc) order.push({name,desc:true}); }
    else if (prev.desc) order.splice(order.indexOf(prev),1);
    else order[order.indexOf(prev)] = {name,desc:true};
    emit("page",{...props.server,index:0,sort:order});
    return;
  }
  sort.value = { index, descending: sort.value?.index === index && !sort.value.descending };
  page.value = 0;
}

watch(() => props.result, () => { page.value = 0; filter.value = ""; sort.value = null; });
watch(filter, () => { page.value = 0; });
</script>

<template>
  <div class="sql-grid" @keydown.f7.prevent="hasValues && (showValue = !showValue)">
    <div v-if="result.columns.length" class="sql-grid-actions">
      <template v-if="data">
        <button v-if="data.engine !== 'clickhouse'" class="btn btn-secondary grid-edit" @click="emit('grid')">{{ i18n.studio.inline }}</button>
        <button class="btn btn-secondary row-insert" @click="emit('change','insert')">{{ i18n.studio.insert }}</button>
        <button class="btn btn-secondary row-import" @click="emit('change','import')">{{ i18n.studio.import }}</button>
      </template>
      <button v-if="server" class="btn btn-secondary server-filters" :aria-pressed="expanded" @click="expanded=!expanded">{{ i18n.studio.filters }} · {{ server.filters.length }}</button>
      <input v-else v-model="filter" class="sql-field" :placeholder="i18n.sql.filter" :aria-label="i18n.sql.filter" />
      <label v-if="!structure">NULL
        <select v-model="marker" class="sql-field"><option v-for="m in nullMarkers" :key="m" :value="m">{{ m || '∅' }}</option></select>
      </label>
      <button v-if="!structure" class="btn btn-secondary" @click="emit('export', visible, marker)">{{ i18n.sql.csv }}</button>
      <button v-if="stream" class="btn btn-secondary stream" :title="i18n.studio.replay" @click="emit('all',marker)">{{ i18n.studio.fullCsv }}</button>
    </div>
    <div v-if="result.columns.length" class="sql-grid-body">
      <div class="sql-grid-scroll" :tabindex="hasValues ? undefined : 0" :aria-label="i18n.sql.results">
        <table>
          <thead>
            <tr>
              <th scope="col">#<button v-if="expanded && server" class="apply-filters" @click="applyFilters">↵</button></th>
              <th v-if="data?.keys.length" scope="col">{{ i18n.studio.actions }}</th>
              <th v-if="related" scope="col">{{i18n.second.related}}</th>
              <th v-for="(column, index) in result.columns" :key="index" scope="col"
                :aria-sort="sort?.index === index ? (sort.descending ? 'descending' : 'ascending') : undefined">
                <button :title="server ? 'Shift + click · ORDER BY' : column.dataType ?? undefined" @click="sortBy(index,$event.shiftKey)">
                  {{ column.name }}
                  <template v-for="(key,n) in server?.sort" :key="key.name"><span v-if="key.name === column.name">{{ n+1 }}{{ key.desc ? "↓" : "↑" }}</span></template>
                  <span v-if="sort?.index === index" aria-hidden="true">{{ sort.descending ? "↓" : "↑" }}</span>
                </button>
                <div v-if="server && expanded">
                  <input v-model="filters[column.name]" class="sql-field filter-value" :aria-label="column.name" @keydown.enter="applyFilters" />
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in pageRows" :key="index">
              <th scope="row">{{ rowOffset + index + 1 }}</th>
              <td v-if="data?.keys.length" class="row-edit">
                <template v-if="data && editableRow(data,row)">
                  <button :title="i18n.studio.update" :aria-label="i18n.studio.update" @click="emit('change','update',row)"><MailIcon name="pen" :size="13" /></button>
                  <button :title="i18n.studio.delete" :aria-label="i18n.studio.delete" @click="emit('change','delete',row)"><MailIcon name="trash" :size="13" /></button>
                </template>
              </td>
              <td v-if="related" class="row-edit"><button class="related-row" :title="i18n.second.related" :aria-label="i18n.second.related" @click="emit('related',row)">↗</button></td>
              <td v-for="(cell, column) in row" :key="column" :title="cell?.slice(0,512)"
                :class="{ 'sql-null': cell === null, 'sql-cell': !structure }"
                :tabindex="structure ? undefined : selectedRow === index && selectedColumn === column ? 0 : -1"
                @focus="selectCell(index, column)" @click="selectCell(index, column)"
                @keydown="navigate" @dblclick="inspectCell(cell)">{{ cell ?? "NULL" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <SqlValuePanel v-if="hasValues && showValue" :column="result.columns[selectedColumn]"
        :row="rowOffset + selectedRow + 1" :value="current ?? null" @close="closePanel" />
    </div>
    <dialog ref="viewer" class="full-cell" @close="fullValue = ''">
      <button class="btn btn-secondary" @click="viewer?.close()">×</button>
      <pre>{{ fullValue }}</pre>
    </dialog>
    <footer class="sql-grid-footer">
      <span v-if="result.columns.length">{{ i18n.sql.rows.replace("{n}", String(visible.length)) }}{{ result.truncated ? "+" : "" }}</span>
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
      <button v-if="!structure && result.columns.length" ref="valueToggle" class="value-toggle" :aria-pressed="showValue" :disabled="!hasValues"
        :title="i18n.studio.value + ' (F7)'" aria-keyshortcuts="F7" @click="showValue = !showValue">
        <MailIcon name="sidebar" :size="14" />{{ i18n.studio.value }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.filter-value { width:10em; margin-top:4px; }
.full-cell { max-width: 80vw; max-height: 75vh; color: inherit; background: var(--bg-primary, Canvas); }
.full-cell pre { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.full-cell button { float: right; position: sticky; top: 0; }
.sql-grid { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.sql-grid-actions, .sql-grid-footer { display: flex; align-items: center; gap: 6px; padding: 4px 8px; flex-wrap: wrap; background: var(--bg-secondary); }
.sql-grid-actions { justify-content: flex-end; border-bottom: 1px solid var(--border-subtle); }
.row-edit { width: 1%; }
.row-edit button { padding: 2px 6px; color: var(--text-secondary); }
.row-edit button:hover { color: var(--accent); }
.sql-grid-actions input { flex: 1 1 7em; max-width: 15em; text-overflow: ellipsis; }
.sql-grid-body { display: flex; flex: 1; min-height: 0; }
.sql-cell { cursor: cell; scroll-margin-top: var(--gr-row-h, 24px); }
.sql-cell[tabindex="0"] { background: var(--bg-active); outline: 1px solid var(--accent); outline-offset: -1px; }
.value-toggle { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; padding: 3px 6px; border-radius: 3px; }
.value-toggle:hover { background: var(--bg-hover); }
.value-toggle[aria-pressed="true"] { color: var(--accent); background: var(--bg-active); }
.sql-grid-scroll { min-width: 0; min-height: 0; flex: 1; overflow: auto; }
table { border-collapse: separate; border-spacing: 0; width: 100%; font-family: var(--font-mono); font-size: var(--font-size-sm); }
th, td { height: var(--gr-row-h, 24px); padding: 2px 8px; line-height: 1.25; white-space: nowrap; max-width: 450px; text-align: left; overflow: hidden; text-overflow: ellipsis; border-right: 1px solid var(--border-subtle); border-bottom: 1px solid var(--border-subtle); }
thead th { position: sticky; top: 0; background: var(--bg-tertiary); font-weight: 600; }
th:first-child { width: 28px; color: var(--text-secondary); text-align: right; }
th button { padding: 0; border: 0; font: inherit; color: inherit; background: transparent; }
th button:hover { color: var(--accent); }
tbody tr:nth-child(even) { background: var(--bg-secondary); }
tbody tr:hover { background: var(--bg-hover); }
.sql-null { color: var(--text-secondary); font-style: italic; }
.sql-grid-footer { color: var(--text-secondary); border-top: 1px solid var(--border-subtle); font-size: var(--font-size-xs); min-height: var(--statusbar-height); }
.sql-page { display: flex; align-items: center; gap: 6px; margin-left: auto; }
</style>
