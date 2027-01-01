<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from "vue";
import type {SqlObject,SqlRows} from "@/composables/useSqlSources";
import type {SqlProfile} from "@/utils/sourceTree";
import {useI18n} from "@/composables/useI18n";
import {useSqlTask} from "@/composables/useSqlTask";
import {mutationSql,partitionSql} from "@/utils/sqlAdmin";
import {qualified} from "@/utils/sqlStudio";
import {fragment,quoteValue,relationName,sqlId} from "@/utils/sqlTools";
import SqlToolDialog from "./SqlToolDialog.vue";
import SqlResultTable from "./SqlResultTable.vue";

const props=defineProps<{profile:SqlProfile; object:SqlObject; mode:"parts"|"mutations"}>();
defineEmits<{close:[]; open:[sql:string]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const remove=ref(false);
const predicate=ref("");
const assignment=ref("");
const partition=ref("");
const ttl=ref("");
const partState=ref("active");
const objectName=ref("");
const definition=ref("");
const projections=["ADD PROJECTION","DROP PROJECTION","MATERIALIZE PROJECTION"];
const extra=(kind:string)=>projections.includes(kind) || kind==="CODEC";
const action=ref("DETACH");
const confirmation=ref("");
const assessment=ref<{sql:string; count:string}>();
const rows=ref<SqlRows>();
let timer=0;
const where=`database=${quoteValue("clickhouse",props.object.schema)} AND table=${quoteValue("clickhouse",props.object.name)}`;
const report=computed(()=>props.mode==="parts"
  ? partState.value==="active"
    ? "SELECT partition_id, any(partition) AS expression, count() AS parts, sum(rows) AS rows, sum(bytes_on_disk) AS bytes FROM system.parts WHERE active AND "+where+" GROUP BY partition_id ORDER BY partition_id"
    : "SELECT partition_id,name,reason,bytes_on_disk FROM system.detached_parts WHERE "+where+" ORDER BY partition_id,name"
  : "SELECT mutation_id, command, create_time, parts_to_do, is_done, latest_fail_reason FROM system.mutations WHERE "+where+" ORDER BY create_time DESC");
const sql=computed(()=>{
  try {
    if(props.mode==="mutations") return mutationSql(props.object,predicate.value,assignment.value,remove.value);
    const command=action.value;
    if (!extra(command)) return partitionSql(props.object,command,partition.value,ttl.value);
    if(!objectName.value.trim())return "";
    const target=qualified("clickhouse",props.object);
    const name=sqlId("clickhouse",objectName.value);
    const body=definition.value.trim();
    if(command==="CODEC") return body && fragment("clickhouse",body)?`ALTER TABLE ${target} MODIFY COLUMN ${name} CODEC(${body});`:"";
    if(command==="ADD PROJECTION") return body && fragment("clickhouse",body)?`ALTER TABLE ${target} ADD PROJECTION ${name} (${body});`:"";
    return `ALTER TABLE ${target} ${command} ${name};`;
  } catch {return "";}
});
async function refresh() { await task(async send=>{rows.value=await send({kind:"read",sql:report.value});}); }
async function estimate() {
  if (!sql.value) return;
  await task(async send=>{
    const statement=sql.value;
    const result=await send({kind:"read",sql:`SELECT count() FROM ${qualified("clickhouse",props.object)} WHERE (${predicate.value})`});
    assessment.value={sql:statement,count:result.rows[0]?.[0] ?? "0"};
  });
}
const allowed=computed(()=>!props.profile.readOnly && !!sql.value && confirmation.value===props.object.name
  && (props.mode==="parts" || assessment.value?.sql===sql.value));
async function apply() {
  if (!allowed.value) return;
  await task(async send=>{
    await send({kind:"query",sql:sql.value});
    confirmation.value="";
    assessment.value=undefined;
    log.notify({kind:"success",title:i18n.value.sql.complete});
    rows.value=await send({kind:"read",sql:report.value});
  });
}
onMounted(()=>{
  void refresh();
  if (props.mode==="mutations") timer=window.setInterval(()=>{if (!busy.value && rows.value?.rows.some(row=>row[4]==="0")) void refresh();},5000);
});
onUnmounted(()=>clearInterval(timer));
</script>

<template>
  <SqlToolDialog :title="t[mode]+' · '+relationName(object)" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <select v-if="mode==='parts'" v-model="partState" class="form-select" :disabled="busy" @change="refresh"><option>active</option><option>detached</option></select>
    <SqlResultTable v-if="rows" :result="rows" structure />
    <fieldset v-if="!profile.readOnly" :disabled="busy" class="sql-tool-fields">
      <template v-if="mode==='parts'">
        <label>{{i18n.studio.actions}}<select v-model="action" class="form-select"><option v-for="kind in ['DETACH','ATTACH','DROP','FREEZE','TTL',...projections,'CODEC']" :key="kind">{{kind}}</option></select></label>
        <label v-if="action==='TTL'">TTL<input v-model="ttl" class="form-input" /></label>
        <template v-else-if="extra(action)">
          <label>{{i18n.studio.identifier}}<input v-model="objectName" class="form-input" /></label>
          <label v-if="action==='ADD PROJECTION' || action==='CODEC'">{{i18n.studio.body}}<input v-model="definition" class="form-input" /></label>
        </template>
        <label v-else>PARTITION ID<input v-model="partition" list="sql-partition-ids" class="form-input" /></label>
        <datalist id="sql-partition-ids"><option v-for="(row,i) in rows?.rows" :key="i" :value="row[0] ?? ''"/></datalist>
      </template>
      <template v-else>
        <label>{{i18n.studio.actions}}<select v-model="remove" class="form-select mutation-kind"><option :value="false">UPDATE</option><option :value="true">DELETE</option></select></label>
        <label v-if="!remove">{{t.assignment}}<input v-model="assignment" class="form-input mutation-assignment" placeholder="status = 'new'" /></label>
        <label>{{t.where}}<input v-model="predicate" class="form-input mutation-predicate" /></label>
        <button class="btn btn-secondary mutation-estimate" :disabled="!sql" @click="estimate">{{t.count}}</button>
        <output v-if="assessment?.sql===sql">{{t.count}} · {{assessment.count}}</output>
      </template>
      <label>{{i18n.studio.confirm.replace('{name}',object.name)}}<input v-model="confirmation" class="form-input mutation-confirm" /></label>
    </fieldset>
    <pre v-if="sql" class="sql-tool-code">{{sql}}</pre>
    <template #footer>
      <button class="btn btn-secondary" :disabled="busy" @click="refresh">{{i18n.sql.refresh}}</button>
      <button v-if="sql" class="btn btn-secondary" :disabled="busy" @click="$emit('open',sql)">{{i18n.studio.openSql}}</button>
      <button v-if="!profile.readOnly" class="btn btn-danger mutation-run" :disabled="busy || !allowed" @click="apply">{{mode==='parts'?t.run:t.runMutation}}</button>
    </template>
  </SqlToolDialog>
</template>
