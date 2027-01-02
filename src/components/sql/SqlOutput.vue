<script setup lang="ts">
import { useI18n } from "@/composables/useI18n";
import type { SqlTab } from "@/composables/useSqlWorkspace";
import type { SqlRows } from "@/composables/useSqlSources";
import type { DataAction, Row, TableData } from "@/utils/sqlData";
import type { Page } from "@/utils/sqlPage";
import LoadingSpinner from "@/components/LoadingSpinner.vue";
import SqlGridEditor from "./SqlGridEditor.vue";
import SqlResultTable from "./SqlResultTable.vue";

defineProps<{ tab: SqlTab; available: boolean; data?: TableData; related: boolean; loading?: boolean }>();
defineEmits<{
  apply: [sql: string, execute: boolean]; grid: []; export: [rows: SqlRows["rows"], marker: string, columns: string[]];
  related: [row: Row]; all: [marker: string]; page: [page: Page]; change: [action: DataAction, original?: Row];
}>();
const showValue = defineModel<boolean>("showValue", { required: true });
const { i18n } = useI18n();
</script>

<template>
  <div class="sql-output">
    <div v-if="(tab.results?.length ?? 0) > 1 && !tab.pending && !loading" class="result-sets">
      <button v-for="(set, i) in tab.results" :key="i" class="toolbar-btn" :disabled="!set.result"
        :aria-pressed="set.result === tab.result" :title="set.sql.slice(0,200)"
        @click="tab.result = set.result; tab.executed = set.sql; tab.elapsed = set.elapsed">{{ i + 1 }} · {{ set.sql.slice(0,24) }}</button>
    </div>
    <div v-if="tab.pending || loading" class="progress-row">
      <LoadingSpinner :label="i18n.sql.running" />
    </div>
    <SqlGridEditor v-else-if="tab.draft" :draft="tab.draft" :disabled="!available"
      @reset="tab.draft = undefined" @apply="(sql, execute) => $emit('apply', sql, execute)" />
    <SqlResultTable v-else-if="tab.result" v-model:show-value="showValue" v-model:column-view="tab.resultColumns"
      :key="tab.id" :result="tab.result" :data="data" :elapsed="tab.elapsed" :server="tab.preview ? tab.page : undefined"
      :stream="!tab.transaction && /^\s*(select|with|values)\b/i.test(tab.executed ?? '')" :related="related"
      @grid="$emit('grid')" @export="(rows, marker, columns) => $emit('export', rows, marker, columns)"
      @related="$emit('related', $event)" @all="$emit('all', $event)" @page="$emit('page', $event)"
      @change="(action, original) => $emit('change', action, original)" />
    <p v-else class="progress-row">{{ i18n.sql.noResult }}</p>
  </div>
</template>

<style scoped>
.sql-output { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: auto; }
.result-sets { display: flex; flex-wrap: wrap; gap: 4px; flex: none; max-height: 70px; overflow: auto; padding: 3px 6px; border-bottom: 1px solid var(--border-subtle); }
.progress-row { padding: 8px; color: var(--text-secondary); }
</style>
