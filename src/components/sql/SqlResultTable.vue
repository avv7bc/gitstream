<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import type { SqlRows } from "@/composables/useSqlSources";

const props = defineProps<{ result: SqlRows; structure?: boolean }>();
const emit = defineEmits<{ export: [] }>();
const { i18n } = useI18n();
const filter = ref("");
const sort = ref<{ index: number; descending: boolean } | null>(null);
const page = ref(0);
const pageSize = 100;
const visible = computed(() => {
  const match = filter.value.trim().toLocaleLowerCase();
  const rows = props.result.rows.filter(row => !match || row.some(cell => cell?.toLocaleLowerCase().includes(match)));
  if (!sort.value) return rows;
  const { index, descending } = sort.value;
  return rows.sort((a, b) => (descending ? -1 : 1)
    * (a[index] ?? "").localeCompare(b[index] ?? "", undefined, { numeric: true }));
});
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
      <input v-model="filter" :placeholder="i18n.sql.filter" :aria-label="i18n.sql.filter" />
      <button v-if="!structure" class="btn btn-secondary" @click="emit('export')">{{ i18n.sql.csv }}</button>
    </div>
    <div v-if="result.columns.length" class="sql-grid-scroll" tabindex="0" :aria-label="i18n.sql.results">
      <table>
        <thead>
          <tr>
            <th scope="col">#</th>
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
            <td v-for="(cell, column) in row" :key="column" :title="cell ?? undefined" :class="{ 'sql-null': cell === null }">{{ cell ?? "NULL" }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer class="sql-grid-footer">
      <span>{{ result.columns.length ? i18n.sql.rows.replace("{n}", String(visible.length))
        : result.affected === null ? i18n.sql.complete : i18n.sql.affected.replace("{n}", String(result.affected)) }}</span>
      <span v-if="result.truncated">{{ i18n.sql.limited }}</span>
      <div v-if="pageCount > 1" class="sql-page">
        <button class="btn btn-secondary" :disabled="page === 0" :aria-label="i18n.sql.previous" @click="page--">‹</button>
        {{ page + 1 }} / {{ pageCount }}
        <button class="btn btn-secondary" :disabled="page + 1 === pageCount" :aria-label="i18n.sql.next" @click="page++">›</button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.sql-grid { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.sql-grid-actions, .sql-grid-footer { display: flex; align-items: center; gap: 7px; padding: 5px 8px; flex-wrap: wrap; }
.sql-grid-actions { justify-content: flex-end; border-bottom: 1px solid var(--border); }
.sql-grid-actions input { max-width: 100%; min-width: 90px; width: 140px; background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border); border-radius: 4px; padding: 4px 6px; }
.sql-grid-scroll { min-height: 0; flex: 1; overflow: auto; }
table { border-collapse: separate; border-spacing: 0; width: 100%; font-family: var(--font-mono, monospace); font-size: var(--font-size-sm); }
th, td { padding: 4px 8px; white-space: pre; max-width: 450px; text-align: left; overflow: hidden; text-overflow: ellipsis; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
thead th { position: sticky; top: 0; background: var(--bg-surface); font-weight: 600; }
th:first-child { width: 28px; color: var(--text-secondary); text-align: right; }
th button { padding: 0; border: 0; font: inherit; color: inherit; background: transparent; }
th button:hover { color: var(--accent); }
tbody tr:nth-child(even) { background: var(--bg-surface); }
tbody tr:hover { background: var(--bg-hover); }
.sql-null { color: var(--text-secondary); font-style: italic; }
.sql-grid-footer { color: var(--text-secondary); border-top: 1px solid var(--border); font-size: var(--font-size-sm); }
.sql-page { display: flex; align-items: center; gap: 6px; margin-left: auto; }
</style>
