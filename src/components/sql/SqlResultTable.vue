<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { nullMarkers, visibleSqlRows } from "@/utils/sqlRows";
import { editableRow, type TableData, type Row, type DataAction } from "@/utils/sqlData";
import MailIcon from "@/components/mail/MailIcon.vue";
import type { SqlRows } from "@/composables/useSqlSources";

const props = defineProps<{ result: SqlRows; structure?: boolean; data?: TableData }>();
const emit = defineEmits<{ export: [rows: SqlRows["rows"], marker: string]; change: [action: DataAction, row?: Row] }>();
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

function sortBy(index: number) {
  sort.value = { index, descending: sort.value?.index === index && !sort.value.descending };
  page.value = 0;
}

watch(() => props.result, () => { page.value = 0; filter.value = ""; sort.value = null; });
watch(filter, () => { page.value = 0; });
</script>

<template>
  <div class="sql-grid">
    <div v-if="result.columns.length" class="sql-grid-actions">
      <template v-if="data">
        <button class="btn btn-secondary row-insert" @click="emit('change','insert')">{{ i18n.studio.insert }}</button>
        <button class="btn btn-secondary row-import" @click="emit('change','import')">{{ i18n.studio.import }}</button>
      </template>
      <input v-model="filter" class="sql-field" :placeholder="i18n.sql.filter" :aria-label="i18n.sql.filter" />
      <label v-if="!structure">NULL
        <select v-model="marker" class="sql-field"><option v-for="m in nullMarkers" :key="m" :value="m">{{ m || '∅' }}</option></select>
      </label>
      <button v-if="!structure" class="btn btn-secondary" @click="emit('export', visible, marker)">{{ i18n.sql.csv }}</button>
    </div>
    <div v-if="result.columns.length" class="sql-grid-scroll" tabindex="0" :aria-label="i18n.sql.results">
      <table>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th v-if="data?.keys.length" scope="col">{{ i18n.studio.actions }}</th>
            <th v-for="(column, index) in result.columns" :key="index" scope="col"
              :aria-sort="sort?.index === index ? (sort.descending ? 'descending' : 'ascending') : undefined">
              <button :title="column.dataType ?? undefined" @click="sortBy(index)">
                {{ column.name }} <span v-if="sort?.index === index" aria-hidden="true">{{ sort.descending ? "↓" : "↑" }}</span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in pageRows" :key="index">
            <th scope="row">{{ page * pageSize + index + 1 }}</th>
            <td v-if="data?.keys.length" class="row-edit">
              <template v-if="editableRow(data,row)">
                <button :title="i18n.studio.update" :aria-label="i18n.studio.update" @click="emit('change','update',row)"><MailIcon name="pen" :size="13" /></button>
                <button :title="i18n.studio.delete" :aria-label="i18n.studio.delete" @click="emit('change','delete',row)"><MailIcon name="trash" :size="13" /></button>
              </template>
            </td>
            <td v-for="(cell, column) in row" :key="column" :title="cell?.slice(0,512)" @dblclick="inspectCell(cell)" :class="{ 'sql-null': cell === null }">{{ cell ?? "NULL" }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <dialog ref="viewer" class="full-cell" @close="fullValue = ''">
      <button class="btn btn-secondary" @click="viewer?.close()">×</button>
      <pre>{{ fullValue }}</pre>
    </dialog>
    <footer class="sql-grid-footer">
      <span v-if="result.columns.length">{{ i18n.sql.rows.replace("{n}", String(visible.length)) }}{{ result.truncated ? "+" : "" }}</span>
      <span v-else-if="result.affected !== null">{{ i18n.sql.affected.replace("{n}", String(result.affected)) }}</span>
      <div v-if="pageCount > 1" class="sql-page">
        <button class="btn btn-secondary" :disabled="page === 0" :aria-label="i18n.sql.previous" @click="page--">‹</button>
        {{ page + 1 }} / {{ pageCount }}
        <button class="btn btn-secondary" :disabled="page + 1 === pageCount" :aria-label="i18n.sql.next" @click="page++">›</button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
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
.sql-grid-scroll { min-height: 0; flex: 1; overflow: auto; }
table { border-collapse: separate; border-spacing: 0; width: 100%; font-family: var(--font-mono); font-size: var(--font-size-sm); }
th, td { height: var(--gr-row-h, 24px); padding: 2px 8px; white-space: pre; max-width: 450px; text-align: left; overflow: hidden; text-overflow: ellipsis; border-right: 1px solid var(--border-subtle); border-bottom: 1px solid var(--border-subtle); }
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
