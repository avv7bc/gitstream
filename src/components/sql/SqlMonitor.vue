<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from "vue";
import type {SqlProfile} from "@/utils/sourceTree";
import type {SqlRows} from "@/composables/useSqlSources";
import {useSqlTask} from "@/composables/useSqlTask";
import {useI18n} from "@/composables/useI18n";
import {quoteValue} from "@/utils/sqlTools";
import SqlToolDialog from "./SqlToolDialog.vue";

const props=defineProps<{profile:SqlProfile}>();
defineEmits<{close:[]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const pg=props.profile.engine==="postgres";
const view=ref<"sessions"|"locks">("sessions");
const auto=ref(false);
const filter=ref("");
const result=ref<SqlRows>();
const confirm=ref<string[]>();
let timer=0;
const display=computed(()=>result.value?.rows.filter(row=>row.some(v=>v?.toLowerCase().includes(filter.value.toLowerCase()))));
const tree=computed(()=>{
  const rows=result.value?.rows ?? [];
  const ids=new Map(rows.map(row=>[row[0],row]));
  const blocked=new Set(rows.filter(row=>row[1]!=="{}").map(row=>row[0]));
  const root=rows.filter(row=>!blocked.has(row[0]));
  const resultRows:{row:SqlRows["rows"][number];depth:number}[]=[];
  const printed=new Set<SqlRows["rows"][number]>();
  function visit(row:SqlRows["rows"][number],depth:number) {
    if (printed.has(row)) return;
    printed.add(row);
    resultRows.push({row,depth});
    for (const child of rows) {
      if (child[1]?.replace(/[{}]/g,"").split(",").includes(row[0] ?? "")) visit(child,depth+1);
    }
  }
  for(const row of [...root,...ids.values()]) visit(row,0);
  return resultRows;
});
const query=()=>pg
  ? view.value==="sessions"
    ? "SELECT pid, query_start, usename, datname, state, wait_event, query FROM pg_catalog.pg_stat_activity WHERE pid<>pg_backend_pid() ORDER BY query_start DESC"
    : "SELECT pid, pg_blocking_pids(pid) AS blocked_by, usename, wait_event, query FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() ORDER BY pid"
  : "SELECT query_id, user, elapsed, read_rows, memory_usage, query FROM system.processes WHERE query_id != currentQueryID() ORDER BY elapsed DESC";
async function refresh() {
  await task(async send=>{result.value=await send({kind:"read",sql:query()});});
}
watch(auto, enabled=>{
  clearInterval(timer);
  if (enabled) timer=window.setInterval(()=>{if (!busy.value && !confirm.value) void refresh();},5000);
});
watch(view,()=>{result.value=undefined; confirm.value=undefined; void refresh();});
onMounted(refresh);
onUnmounted(()=>clearInterval(timer));
function select(row:SqlRows["rows"][number]) {
  if (props.profile.readOnly || !row[0] || (pg && !row[1])) return;
  confirm.value=[row[0],row[1] ?? ""];
}
async function kill() {
  const target=confirm.value;
  if (!target || props.profile.readOnly) return;
  await task(async send=>{
    const [id,started]=target;
    if (pg && !/^[1-9]\d*$/.test(id)) throw new Error("Invalid PID");
    const sql=pg
      ? `SELECT pg_cancel_backend(pid) AS cancelled FROM pg_catalog.pg_stat_activity
         WHERE pid=${id} AND query_start=${quoteValue("postgres",started)}::timestamptz AND state='active'`
      : `KILL QUERY WHERE query_id=${quoteValue("clickhouse",id)} SYNC`;
    const outcome=await send({kind:"query",sql});
    const ok=pg?outcome.rows[0]?.[0]==="t":outcome.rows.some(row=>row[0]==="finished");
    log.notify({kind:ok?"success":"warning",title:ok?i18n.value.sql.cancelled:i18n.value.studio.missing});
    confirm.value=undefined;
    result.value=await send({kind:"read",sql:query()});
  });
}
</script>

<template>
  <SqlToolDialog :title="t.monitor" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <div class="sql-tool-actions">
      <select v-if="pg" v-model="view" :disabled="busy" class="form-select"><option value="sessions">{{i18n.studio.sessions}}</option><option value="locks">{{i18n.studio.locks}}</option></select>
      <input v-model="filter" class="sql-field" :placeholder="i18n.sql.filter"/>
      <button class="btn btn-secondary monitor-refresh" :disabled="busy" @click="refresh">{{i18n.sql.refresh}}</button>
      <label><input v-model="auto" type="checkbox"/> {{t.refreshAuto}}</label>
    </div>
    <table v-if="result" class="sql-tool-table monitor">
      <thead><tr><th v-for="col in result.columns" :key="col.name">{{col.name}}</th><th v-if="view==='sessions' && !profile.readOnly" /></tr></thead>
      <tbody v-if="view==='locks'">
        <tr v-for="item in tree.filter(n=>display?.includes(n.row))" :key="item.row[0] ?? ''">
          <td v-for="(value,j) in item.row" :key="j" :style="j===0?{paddingLeft:8+item.depth*20+'px'}:undefined">{{value}}</td>
        </tr>
      </tbody>
      <tbody v-else>
        <tr v-for="row in display" :key="row[0] ?? ''">
          <td v-for="(value,j) in row" :key="j" :title="value ?? undefined">{{value?.slice(0,200)}}</td>
          <td v-if="!profile.readOnly"><button class="toolbar-btn" :disabled="busy || (pg && row[4]!=='active')" @click="select(row)">{{t.cancelStatement}}</button></td>
        </tr>
      </tbody>
    </table>
    <template #footer v-if="confirm">
      <span>{{t.cancelConfirm}} · {{confirm[0]}}</span>
      <button class="btn btn-secondary" :disabled="busy" @click="confirm=undefined">{{i18n.mail.cancel}}</button>
      <button class="btn btn-danger" :disabled="busy" @click="kill">{{t.cancelStatement}}</button>
    </template>
  </SqlToolDialog>
</template>
