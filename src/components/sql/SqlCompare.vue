<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, executeSql, type SqlObject, type SqlRows } from "@/composables/useSqlSources";
import type { SqlProfile } from "@/utils/sourceTree";
import { columnDifferences, distinctRows } from "@/utils/sqlRelations";
import { isRelation, objectKey, qualified } from "@/utils/sqlStudio";
import MailIcon from "@/components/mail/MailIcon.vue";

const props = defineProps<{ object: SqlObject; profile: SqlProfile; objects: SqlObject[]; columns: SqlRows }>();
const emit = defineEmits<{ close: []; open: [sql: string]; error: [error: unknown] }>();
const { i18n } = useI18n();
const choices = computed(() => props.objects.filter(o => isRelation(o) && objectKey(o) !== objectKey(props.object)));
const key = ref("");
const other = computed(() => choices.value.find(o => objectKey(o) === key.value));
const result = shallowRef<SqlRows>();
const changes = computed(() => result.value ? columnDifferences(props.columns.rows, result.value.rows) : []);
const sql = computed(() => other.value && result.value ?
  distinctRows(props.profile.engine, props.object, other.value, props.columns.rows, result.value.rows) : "");
let request: string | null = null;
function cancel() {
  if (request) void cancelSql(request).catch(() => undefined);
  request = null;
}
onUnmounted(cancel);
watch(other, async object => {
  cancel();
  result.value = undefined;
  if (!object) return;
  const id = request = crypto.randomUUID();
  try {
    const data = await executeSql(props.profile, { kind: "columns", schema: object.schema, table: object.name }, id);
    if (request !== id) return;
    if (data.truncated || props.columns.truncated) emit("error", i18n.value.sql.limited);
    else result.value = data;
  } catch (error) {
    if (request === id) emit("error",error);
  } finally {
    if (request === id) request = null;
  }
});
</script>

<template>
  <section class="comparison">
    <div class="controls">
      <span>A · {{ qualified(profile.engine,object) }}</span>
      <select v-model="key" class="sql-field" :aria-label="i18n.studio.compare">
        <option value="">B · {{ i18n.studio.action.table }}</option>
        <option v-for="o in choices" :key="objectKey(o)" :value="objectKey(o)">{{ qualified(profile.engine,o) }}</option>
      </select>
      <button class="btn btn-secondary" :disabled="!sql" @click="emit('open',sql)">{{ i18n.studio.sets }}</button>
      <button class="toolbar-btn" :aria-label="i18n.toast.close" @click="emit('close')"><MailIcon name="x" /></button>
    </div>
    <table v-if="result">
      <thead><tr><th>{{ i18n.studio.differences }} · {{ changes.length }}</th>
        <th v-for="tag in ['A','B']" :key="tag">{{ tag }} · {{ columns.columns.slice(1).map(c => c.name).join(' / ') }}</th>
      </tr></thead>
      <tbody>
        <tr v-for="row in changes" :key="String(row.name)">
          <td>{{ row.name }}</td>
          <td v-for="(values,i) in [row.left,row.right]" :key="i">{{ values?.map(v => v ?? 'NULL').join(' / ') ?? '—' }}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.comparison { overflow: auto; user-select: text; }
.controls { display: flex; padding: 6px 8px; gap: 8px; align-items: center; flex-wrap: wrap; }
.controls select { max-width: 40%; }
.controls button:last-child { margin-left: auto; }
table { width: 100%; border-collapse: collapse; }
td, th { text-align: left; padding: 5px 8px; border: 1px solid var(--border-subtle); overflow-wrap: anywhere; }
th { color: var(--text-secondary); background: var(--bg-secondary); }
td { font-family: var(--font-mono); }
</style>
