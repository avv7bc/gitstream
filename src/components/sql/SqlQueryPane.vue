<script setup lang="ts">
import { computed,ref } from "vue";
import { bindParameters,parameters,queryRelations,type Parameter } from "@/utils/sqlEditorTools";
import { showSqlToast } from "@/composables/useToast";
import SqlToolDialog from "./SqlToolDialog.vue";
import type { SqlTab } from "@/composables/useSqlWorkspace";
import type { SqlEngine } from "@/utils/sourceTree";
import { useI18n } from "@/composables/useI18n";
import SqlEditor from "./SqlEditor.vue";

const props = defineProps<{
  tab: SqlTab;
  available: boolean;
  schema: Record<string, string[]>;
  engine: SqlEngine;
  sessions: boolean;
}>();
const emit = defineEmits<{
  profile: [sql:string]; script: [sql: string, tab: SqlTab]; jump: [term: string]; file: [write: boolean,tab: SqlTab];
  run: [sql: string, tab: SqlTab]; cancel: [tab: SqlTab]; save: [name: string, tab: SqlTab]; explain: [query: string] }>();
const { i18n } = useI18n();
const editor = ref<InstanceType<typeof SqlEditor>>();
const saving = ref(false);
const point = ref("sp1");
const name = ref("");
const line=ref(1);
const editing=ref<{sql:string;script:boolean; values:Parameter[]}>();
const completion=computed(()=>{
  const schema={...props.schema};
  for (const {name,alias} of queryRelations(props.tab.sql,props.engine)) {
    if (alias) schema[alias]=schema[name] ?? schema[name.toLowerCase()] ?? [];
  }
  return schema;
});
const templates=computed(()=>{
  const q=Object.keys(props.schema).find(name=>name.includes(".")) ?? Object.keys(props.schema)[0] ?? "table_name";
  const table=q.split(".").map(n=>'"'+n.replaceAll('"','""')+'"').join(".");
  return {
    "SELECT … WHERE":`SELECT * FROM ${table}\nWHERE id = :id;`,
    "COUNT / GROUP BY":`SELECT column_name, COUNT(*) AS quantity\nFROM ${table}\nGROUP BY column_name;`,
    "INSERT":`INSERT INTO ${table} (column_name) VALUES (:value);`,
    "WITH … SELECT":`WITH source AS (SELECT * FROM ${table})\nSELECT * FROM source;`,
  };
});
async function format() {
  try {
    const {format}=await import("sql-formatter");
    props.tab.sql=format(props.tab.sql,{
      language:props.engine==="postgres"?"postgresql":props.engine,
      keywordCase:"upper",paramTypes:{named:[":"]},
    });
  } catch(error) { showSqlToast({kind:"error",title:i18n.value.sql.error,text:String(error)}); }
}
function query(sql:string,script=false) {
  const names=parameters(sql,props.engine);
  if (names.length) {
    editing.value={sql,script,values:names.map(name=>({name,kind:"text",value:""}))};
    return;
  }
  if (script) emit("script",sql,props.tab);
  else emit("run",sql,props.tab);
}
function applyParameters() {
  const form=editing.value;
  if (!form) return;
  try {
    const bound=bindParameters(form.sql,props.engine,form.values);
    editing.value=undefined;
    if (form.script) emit("script",bound,props.tab);
    else emit("run",bound,props.tab);
  } catch(error) {showSqlToast({kind:"error",title:i18n.value.sql.error,text:String(error)});}
}
function save() {
  if (!name.value.trim() || !props.tab.sql.trim()) return;
  emit("save", name.value.trim(), props.tab);
  saving.value = false;
}
</script>

<template>
  <div class="sql-editor-pane">
    <div class="sql-strip">
      <button v-if="tab.pending" class="btn btn-secondary" @click="emit('cancel', tab)">{{ i18n.sql.cancel }}</button>
      <button v-else class="btn btn-primary" :disabled="!available || !tab.sql.trim()" title="Ctrl / ⌘ + Enter" @click="editor?.run()">▶ {{ i18n.sql.run }}</button>
      <button class="toolbar-btn" :disabled="!available || !tab.sql.trim()"
        @click="emit('explain', editor?.selectedQuery().trim() || tab.sql)">{{ i18n.studio.explain }}</button>
      <button class="toolbar-btn sql-open" @click="emit('file',false,tab)">{{ i18n.studio.openFile }}</button>
      <button class="toolbar-btn" @click="emit('file',true,tab)">{{ i18n.studio.saveFile }}</button>
      <button class="toolbar-btn run-script" :disabled="!available || !!tab.pending" @click="query(editor?.selectedQuery().trim() || tab.sql,true)">▶ {{ i18n.studio.script }}</button>
      <label><input v-model="tab.keepGoing" type="checkbox" /> {{ i18n.studio.keepGoing }}</label>
      <button class="toolbar-btn jump" :disabled="!available" @click="emit('jump',editor?.objectName() ?? '')">{{ i18n.studio.jump }}</button>
      <button class="toolbar-btn profile-query" :disabled="!available || !!tab.pending || !tab.sql.trim()"
        @click="emit('profile',editor?.selectedQuery().trim() || tab.sql)">{{i18n.second.profile}}</button>
      <button class="toolbar-btn format-sql" :disabled="!!tab.pending || !tab.sql.trim()" @click="format">{{i18n.second.format}}</button>
      <select class="sql-field" :aria-label="i18n.second.templates" @change="tab.sql=($event.target as HTMLSelectElement).value; ($event.target as HTMLSelectElement).value=''">
        <option value="">{{i18n.second.templates}}</option>
        <option v-for="(sql,name) in templates" :key="name" :value="sql">{{name}}</option>
      </select>
      <button v-if="tab.errorOffset!==undefined" class="toolbar-btn" @click="editor?.navigate(tab.errorOffset)">{{i18n.second.goError}}</button>
      <input v-model.number="line" type="number" min="1" class="sql-field line-no" :aria-label="i18n.second.line" @keydown.enter="editor?.navigateLine(line || 1)"/>
      <button class="toolbar-btn" @click="editor?.navigateLine(line || 1)">{{i18n.second.goLine}}</button>
      <slot />
      <button class="toolbar-btn" :disabled="!tab.sql.trim()" @click="name = tab.name; saving = true">{{ i18n.sql.saveQuery }}</button>
    </div>
    <div v-if="sessions" class="sql-strip transactions">
      <label><input type="checkbox" :checked="!tab.manual" :disabled="!!tab.transaction || !!tab.pending" @change="tab.manual = !tab.manual" /> Auto-commit</label>
      <button v-for="cmd in ['BEGIN','COMMIT','ROLLBACK']" :key="cmd" class="toolbar-btn"
        :disabled="!available || !!tab.pending || (cmd === 'BEGIN' ? !!tab.transaction : !tab.transaction)"
        @click="emit('run',cmd,tab)">{{ cmd }}</button>
      <template v-if="tab.transaction">
        <input v-model="point" class="sql-field" maxlength="40" aria-label="SAVEPOINT" />
        <button v-for="cmd in ['SAVEPOINT','ROLLBACK TO','RELEASE']" :key="cmd" class="toolbar-btn"
          :disabled="!available || !!tab.pending || !/^[a-zA-Z_]\w*$/.test(point)" @click="emit('run',cmd+' '+point,tab)">{{ cmd }}</button>
      </template>
    </div>
    <form v-if="saving" class="sql-strip sql-name-form" @submit.prevent="save" @keydown.esc="saving = false">
      <input v-model="name" class="sql-field" :placeholder="i18n.sql.queryName" :aria-label="i18n.sql.queryName" required />
      <button type="submit" class="btn btn-primary">{{ i18n.mail.save }}</button>
      <button type="button" class="btn btn-secondary" @click="saving = false">{{ i18n.dialog.confirm.cancel }}</button>
    </form>
    <SqlEditor ref="editor" v-model="tab.sql" :engine="engine" :title="i18n.sql.editor" :schema="completion" @run="query" />
    <SqlToolDialog v-if="editing" :title="i18n.second.parameters" @close="editing=undefined">
      <div class="sql-tool-fields">
        <template v-for="param in editing.values" :key="param.name">
          <label>:{{param.name}}<select v-model="param.kind" class="form-select"><option value="text">TEXT</option><option value="number">NUMBER</option><option value="boolean">BOOLEAN</option><option value="null">NULL</option></select></label>
          <label v-if="param.kind!=='null'">{{i18n.studio.value}}<input v-model="param.value" class="form-input query-parameter" :aria-label="param.name" @keydown.enter="applyParameters" /></label>
        </template>
      </div>
      <template #footer><button class="btn btn-primary run-parameters" @click="applyParameters">{{i18n.second.run}}</button></template>
    </SqlToolDialog>
  </div>
</template>

<style scoped>
.line-no { width:5em; }
.sql-editor-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: 1; overflow: auto; }
.sql-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 4px 8px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-secondary); }
.transactions input.sql-field { width: 7em; }
.sql-name-form input { flex: 1 1 10em; min-width: 0; }
</style>
