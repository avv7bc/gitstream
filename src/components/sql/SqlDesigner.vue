<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { showSqlToast } from "@/composables/useToast";
import { cancelSql, executeSql, type SqlObject, type SqlRows } from "@/composables/useSqlSources";
import type { SqlProfile } from "@/utils/sourceTree";
import { actions, creations, design, destructive, draft, emptyField, label, type Action } from "@/utils/sqlStudio";
import SqlChange from "./SqlChange.vue";

const props = defineProps<{
  profile: SqlProfile; schemas: string[]; schema: string; object?: SqlObject; columns?: SqlRows | null; disabled: boolean;
}>();
const emit = defineEmits<{ close: []; submit: [sql: string, execute: boolean] }>();
const { i18n } = useI18n();
const t = computed(() => i18n.value.studio);
const engine = props.profile.engine;
const pg = engine === "postgres", ch = engine === "clickhouse";
const fkModes=["NO ACTION","RESTRICT","CASCADE","SET NULL","SET DEFAULT"];
const choices = computed(() => (props.object ? actions(engine, props.object) : creations(engine))
  .filter(action => !props.profile.readOnly || action === "select"));
const action = ref<Action>(choices.value[0]);
const form = ref(draft(engine, props.schema));
const names = computed(() => props.columns?.rows.flatMap(row => row[0] ?? []) ?? []);
const sql = computed(() => design(engine, action.value, form.value, props.object));
const title = computed(() => props.object ? props.object.schema + " · " + label(props.object) : t.value.create);
const schemaLabel = computed(() => ch ? t.value.action.database : t.value.action.schema);
const showName = computed(() => !props.object || ["clone","copyRows","rename","renameColumn","constraint","foreignKey","dropConstraint","index","trigger"].includes(action.value));
const gridColumns = computed(() => {
  const count = 2 + Number(action.value === "table");
  return `repeat(3,minmax(110px,1fr)) repeat(${count},max-content)`;
});
const confirm = computed(() => {
  if (!destructive(action.value)) return;
  return action.value === "dropColumn" ? form.value.column : action.value === "dropConstraint" ? form.value.name : props.object?.name;
});
const types = pg ? ["integer","bigint","serial","bigserial","text","varchar(255)","boolean","date","timestamp","timestamptz","numeric(12,2)","uuid","jsonb","bytea"]
  : ch ? ["String","UInt64","Int32","Float64","Date","DateTime","UUID","Nullable(String)"] : ["INTEGER","TEXT","REAL","BLOB","NUMERIC"];
watch(action, (value, _, cleanup) => {
  const d = draft(engine, props.object ? props.schema : form.value.schema);
  if (value === "move") d.schema = "";
  if (value === "copyRows" || value === "clone") {
    d.schema = props.schema;
    d.name = props.object?.name + "_copy";
  }
  if (value === "rename") d.name = props.object?.name ?? "";
  if (["function","view","materialized"].includes(value)) d.expression = ch && value === "function" ? "x + 1" : "SELECT 1";
  if (ch && value === "function") d.args = "x";
  if (value === "procedure") { d.language = "plpgsql"; d.expression = "BEGIN\n  NULL;\nEND;"; }
  if (["renameColumn","dropColumn","modifyType","setDefault","nullable","foreignKey"].includes(value)) d.column = names.value[0] ?? "";
  form.value = d;
  const object = props.object;
  if (value !== "call" || !object) return;
  const request = crypto.randomUUID();
  let active = true;
  cleanup(() => { active = false; void cancelSql(request); });
  executeSql(props.profile, { kind: "details", section: "arguments", objectId: object.id,
    schema: object.schema, table: object.name, objectKind: object.kind }, request).then(result => {
    if (!active) return;
    if (result.truncated) throw new Error(i18n.value.sql.limited);
    form.value.parameters = result.rows.map(([name,type,mode,optional,overloaded],i) => ({
      name: name || "$" + (i + 1), type: type ?? "", mode: mode ?? "i", value: "",
      // Omitting a default can make a shorter overload win.
      optional: optional === "t" && overloaded === "f",
    }));
  }).catch(error => {
    if (active) showSqlToast({ kind: "error", title: t.value.arguments, text: String(error) });
  });
}, { immediate: true });
watch(() => [action.value, form.value.column], ([,value]) => {
  const row = props.columns?.rows.find(r => r[0] === value);
  if (action.value === "modifyType") form.value.expression = row?.[1] ?? "";
  if (action.value === "renameColumn") form.value.name = value;
  if (action.value === "setDefault") form.value.expression = row?.[3] ?? "";
  if (action.value === "nullable") form.value.required = row?.[2] === "f";
});
</script>

<template>
  <SqlChange :title="title" :sql="sql" :confirm="confirm" :disabled="disabled || (action === 'call' && !sql)"
    @close="emit('close')" @submit="(s,run) => emit('submit',s,run)">
    <div class="fields">
      <label>{{ object ? t.actions : t.objectType }}
        <select v-model="action" class="form-select studio-action">
          <option v-for="a in choices" :key="a" :value="a">{{ a === "schema" ? schemaLabel : t.action[a] }}</option>
        </select>
      </label>
      <label v-if="(!object || ['move','copyRows','clone'].includes(action)) && engine !== 'sqlite' && !['schema','database'].includes(action) && !(ch && action === 'function')">
        {{ schemaLabel }}<input v-model="form.schema" class="form-input" list="studio-schemas" />
      </label>
      <datalist id="studio-schemas"><option v-for="s in schemas" :key="s" :value="s" /></datalist>
      <label v-if="['renameColumn','dropColumn','modifyType','setDefault','nullable','foreignKey'].includes(action)">
        {{ t.column }}<select v-model="form.column" class="form-select">
          <option v-for="name in names" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <label v-if="showName">{{ action.startsWith("rename") ? t.newName : t.identifier }}
        <input v-model="form.name" class="form-input studio-name" spellcheck="false" />
      </label>
      <label v-if="pg && ['schema','database','owner'].includes(action)">{{ t.owner }}<input v-model="form.owner" class="form-input" /></label>
      <template v-if="action === 'grant' || action === 'revoke'">
        <label>{{ t.role }}<input v-model="form.owner" class="form-input" /></label>
        <label>{{ t.section.access }}<select v-model="form.privilege" class="form-select">
          <option v-for="right in ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']" :key="right">{{ right }}</option>
        </select></label>
      </template>
      <label v-if="action === 'constraint'">{{ t.action.constraint }}
        <select v-model="form.key" class="form-select"><option>UNIQUE</option><option>PRIMARY KEY</option><option>CHECK</option></select>
      </label>
      <label v-if="action === 'nullable'" class="check"><input v-model="form.required" type="checkbox" /> NOT NULL</label>
      <label v-if="action === 'index' && !ch" class="check"><input v-model="form.unique" type="checkbox" /> {{ t.unique }}</label>
    </div>
    <template v-if="action === 'table' || action === 'addColumn'">
      <div class="column-grid" :style="{ gridTemplateColumns: gridColumns }">
        <span>{{ t.identifier }}</span><span>{{ t.fieldType }}</span><span>{{ t.defaultValue }}</span>
        <span>{{ ch ? "CODEC" : "NOT NULL" }}</span><span v-if="action === 'table'">{{ ch ? t.orderKey : 'PK' }}</span><span />
        <template v-for="(field, index) in form.fields" :key="index">
          <input v-model="field.name" class="form-input field-name" :aria-label="t.column" spellcheck="false" />
          <input v-model="field.type" class="form-input field-type" list="studio-types" :aria-label="t.fieldType" spellcheck="false" />
          <input v-model="field.initial" class="form-input" :aria-label="t.defaultValue" />
          <input v-if="ch" v-model="field.codec" class="form-input" aria-label="CODEC" />
          <input v-else v-model="field.required" type="checkbox" aria-label="NOT NULL" />
          <input v-if="action === 'table'" v-model="field.pk" type="checkbox" :aria-label="ch ? t.orderKey : 'PK'" />
          <button :disabled="form.fields.length === 1" :aria-label="t.action.dropColumn" @click="form.fields.splice(index, 1)">×</button>
        </template>
      </div>
      <datalist id="studio-types"><option v-for="type in types" :key="type" :value="type" /></datalist>
      <button v-if="action === 'table'" class="btn btn-secondary add-field" @click="form.fields.push(emptyField(engine))">＋ {{ t.addField }}</button>
    </template>
    <div v-if="ch && action==='table'" class="fields">
      <label>ENGINE<select v-model="form.tableEngine" class="form-select"><option v-for="name in ['MergeTree','ReplacingMergeTree','SummingMergeTree','AggregatingMergeTree','Log','Memory']" :key="name">{{name}}</option></select></label>
      <template v-if="form.tableEngine.endsWith('MergeTree')">
        <label>PARTITION BY<input v-model="form.partition" class="form-input" /></label>
        <label>TTL<input v-model="form.ttl" class="form-input" /></label>
        <label>PROJECTION<input v-model="form.projectionName" class="form-input" /></label>
        <label>SELECT<input v-model="form.projectionSql" class="form-input" /></label>
      </template>
    </div>
    <div v-if="pg && action==='index'" class="fields">
      <label>USING<select v-model="form.indexMethod" class="form-select"><option v-for="method in ['btree','hash','gist','spgist','gin','brin']" :key="method">{{ method }}</option></select></label>
      <label>{{ t.body }}<input v-model="form.indexExpression" class="form-input" placeholder="lower(name)" /></label>
      <label>WHERE<input v-model="form.indexPredicate" class="form-input" /></label>
      <label>INCLUDE<input v-model="form.include" class="form-input" /></label>
    </div>
    <div v-if="['select','index'].includes(action) || (action === 'constraint' && form.key !== 'CHECK')" class="selection">
      <label v-for="name in names" :key="name" class="check"><input v-model="form.selected" type="checkbox" :value="name" />{{ name }}</label>
    </div>
    <div v-if="action === 'select'" class="fields">
      <label>WHERE<input v-model="form.condition" class="form-input" /></label>
      <label>ORDER BY<select v-model="form.column" class="form-select"><option value="">—</option><option v-for="name in names" :key="name">{{ name }}</option></select></label>
      <label class="check"><input v-model="form.descending" type="checkbox" /> DESC</label>
      <label>LIMIT<input v-model.number="form.limit" class="form-input" type="number" min="1" max="1000" /></label>
    </div>
    <div v-if="action === 'foreignKey'" class="fields">
      <label>{{ schemaLabel }}<input v-model="form.targetSchema" class="form-input" list="studio-schemas" /></label>
      <label>{{ t.target }}<input v-model="form.target" class="form-input" /></label>
      <label>{{ t.targetColumn }}<input v-model="form.targetColumn" class="form-input" /></label>
      <label>ON DELETE<select v-model="form.onDelete" class="form-select"><option v-for="mode in fkModes" :key="mode">{{ mode }}</option></select></label>
      <label>ON UPDATE<select v-model="form.onUpdate" class="form-select"><option v-for="mode in fkModes" :key="mode">{{ mode }}</option></select></label>
      <label>DEFERRABLE<select v-model="form.deferred" class="form-select"><option value="">NOT DEFERRABLE</option><option>DEFERRABLE INITIALLY IMMEDIATE</option><option>DEFERRABLE INITIALLY DEFERRED</option></select></label>
      <template v-for="(pair,i) in form.references" :key="i">
        <label>{{ t.column }}<select v-model="pair.local" class="form-select"><option v-for="name in names" :key="name">{{ name }}</option></select></label>
        <label>{{ t.targetColumn }}<input v-model="pair.remote" class="form-input" /></label>
        <button class="btn btn-secondary" @click="form.references.splice(i,1)">×</button>
      </template>
      <button class="btn btn-secondary" @click="form.references.push({local:'',remote:''})">＋ {{ t.column }}</button>
    </div>
    <div v-if="['function','procedure','call'].includes(action)" class="fields">
      <label v-if="action !== 'call'">{{ t.arguments }}<input v-model="form.args" class="form-input" /></label>
      <label v-for="(arg,index) in form.parameters" :key="index">
        {{ ({ i: "IN", b: "INOUT", o: "OUT", v: "VARIADIC", t: "TABLE" } as Record<string,string>)[arg.mode] }}
        {{ arg.name }} · {{ arg.type }}
        <input v-if="arg.mode !== 'o' && arg.mode !== 't'" v-model="arg.value" class="form-input routine-param"
          :placeholder="arg.optional ? 'DEFAULT' : 'SQL'" />
      </label>
      <label v-if="pg && action === 'function'">{{ t.returns }}<input v-model="form.returns" class="form-input" /></label>
      <label v-if="pg && action !== 'call'">LANGUAGE<select v-model="form.language" class="form-select"><option>sql</option><option>plpgsql</option></select></label>
    </div>
    <div v-if="action === 'trigger'" class="fields">
      <select v-model="form.timing" aria-label="BEFORE / AFTER" class="form-select"><option>BEFORE</option><option>AFTER</option></select>
      <select v-model="form.event" aria-label="INSERT / UPDATE / DELETE" class="form-select"><option>INSERT</option><option>UPDATE</option><option>DELETE</option></select>
    </div>
    <label v-if="['view','materialized','function','procedure','enum','comment','trigger'].includes(action)">
      {{ action === 'enum' ? t.values : action === 'comment' ? t.action.comment : action === 'trigger' && pg ? "EXECUTE FUNCTION" : t.body }}
      <textarea v-model="form.expression" class="form-input" spellcheck="false" />
    </label>
    <label v-if="action === 'modifyType' || action === 'setDefault' || (action === 'constraint' && form.key === 'CHECK')">
      {{ action === 'modifyType' ? t.fieldType : action === 'setDefault' ? t.defaultValue : "CHECK" }}
      <input v-model="form.expression" class="form-input" />
    </label>
  </SqlChange>
</template>

<style scoped>
.column-grid { display: grid; align-items: center; gap: 7px; overflow-x: auto; }
.column-grid > span:first-child, .field-name { grid-column: 1; }
.column-grid > span { color: var(--text-secondary); font-size: var(--font-size-xs); }
.column-grid > input[type=checkbox] { justify-self: center; }
.column-grid > button { padding: 5px; }
.column-grid > button:disabled { visibility: hidden; }
.add-field { justify-self: start; }
.selection { display: flex; flex-wrap: wrap; gap: 8px 16px; max-height: 20vh; overflow: auto; }
</style>
