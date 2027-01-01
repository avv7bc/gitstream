<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "@/composables/useI18n";
import { showSqlToast } from "@/composables/useToast";
import { changeRows, csvInsert, type DataAction, type Row, type TableData } from "@/utils/sqlData";
import { nullMarkers } from "@/utils/sqlRows";
import SqlChange from "./SqlChange.vue";

const props = defineProps<{ data: TableData; action: DataAction; original?: Row; disabled: boolean }>();
const emit = defineEmits<{ close: []; submit: [sql: string, execute: boolean] }>();
const { i18n } = useI18n();
const fields = ref(props.data.names.map((name, i) => ({
  name, mode: props.original ? props.original[i] === null ? "null" : "value" : "skip",
  value: props.original?.[i] ?? "",
})));
const marker = ref<string>(nullMarkers[0]);
const source = ref("");
const imported = computed(() => csvInsert(props.data, source.value, marker.value));
const sql = computed(() => props.action === "import" ? imported.value :
  changeRows(props.data, props.action, fields.value.map(field => field.mode === "skip" ? undefined :
    field.mode === "null" ? null : field.value), props.original));
let generation = 0;
async function readFile(event: Event) {
  const request = ++generation;
  const file = (event.target as HTMLInputElement).files?.[0];
  source.value = "";
  if (!file) return;
  try {
    if (file.size <= 1024 * 1024) {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (request !== generation) return;
      source.value = text;
    }
    if (!imported.value) showSqlToast({ kind: "warning", title: i18n.value.studio.invalidCsv });
  } catch (error) {
    if (request === generation) showSqlToast({ kind: "error", title: i18n.value.studio.invalidCsv, text: String(error) });
  }
}
</script>

<template>
  <SqlChange :title="i18n.studio[action] + ' · ' + data.object.schema + '.' + data.object.name" :sql="sql"
    :disabled="disabled || !sql" :confirm="action === 'delete' ? data.object.name : undefined"
    @close="emit('close')" @submit="(s,run) => emit('submit',s,run)">
    <label v-if="action === 'import'">CSV · UTF-8
      NULL <select v-model="marker" class="form-select"><option v-for="m in nullMarkers" :key="m" :value="m">{{ m || '∅' }}</option></select>
      <input type="file" accept=".csv,text/csv" @change="readFile" />
    </label>
    <div v-else-if="action !== 'delete'" class="data-fields">
      <template v-for="field in fields" :key="field.name">
        <span>{{ field.name }}</span>
        <select v-model="field.mode" class="form-select" :aria-label="field.name">
          <option v-if="action === 'insert'" value="skip">{{ i18n.studio.ignore }}</option>
          <option value="value">{{ i18n.studio.value }}</option>
          <option value="null">NULL</option>
        </select>
        <textarea v-model="field.value" class="form-input" :disabled="field.mode === 'null'" :aria-label="field.name"
          @input="field.mode = 'value'" />
      </template>
    </div>
  </SqlChange>
</template>

<style scoped>
.data-fields { display: grid; grid-template-columns: minmax(70px,1fr) minmax(106px,1fr) 3fr; align-items: center; gap: 6px; overflow-wrap: anywhere; }
.data-fields textarea.form-input { height: 34px; min-height: 34px; }
</style>
