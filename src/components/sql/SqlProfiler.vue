<script setup lang="ts">
import {computed,ref} from "vue";
import type {SqlProfile} from "@/utils/sourceTree";
import {useSqlTask} from "@/composables/useSqlTask";
import {useI18n} from "@/composables/useI18n";
import {requireFull} from "@/utils/sqlTools";
import {planRows,type PlanNode} from "@/utils/sqlPlans";
import {splitScript} from "@/utils/sqlScript";
import SqlToolDialog from "./SqlToolDialog.vue";

const props=defineProps<{profile:SqlProfile; query:string}>();
defineEmits<{close:[];open:[sql:string]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel}=useSqlTask(props.profile);
const history=ref<{nodes:PlanNode[]; elapsed:number; actual:boolean; rows?:number}[]>([]);
const selected=ref(0);
const baseline=ref(-1);
const confirmation=ref(false);
const current=computed(()=>history.value[selected.value]);
const prior=computed(()=>history.value[baseline.value]);
const engine=props.profile.engine;
const text=props.query.trim().replace(/;\s*$/,"");
const selectOnly=()=>{
  const statements=splitScript(text,engine);
  if (statements.length!==1 || !/^(SELECT|WITH|VALUES)\b/.test(statements[0].command)) throw new Error(t.value.choose);
};
function explain(actual=false) {
  return (engine==="postgres"?(actual?"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ":"EXPLAIN (FORMAT JSON) ")
    :engine==="sqlite"?"EXPLAIN QUERY PLAN ":"EXPLAIN json=1 ")+text;
}
async function run(actual:boolean) {
  if(actual && !confirmation.value) return;
  await task(async send=>{
    selectOnly();
    const start=performance.now();
    const result=requireFull(await send({kind:"read",sql:explain(actual)}));
    const nodes=planRows(engine,result);
    const report=actual && engine!=="postgres" ? await send({kind:"read",sql:text}) : undefined;
    history.value.unshift({nodes,elapsed:performance.now()-start,actual,rows:report?.rows.length});
    history.value.splice(10);
    selected.value=0;
    baseline.value=history.value.length>1?1:-1;
    confirmation.value=false;
  });
}
const peak=computed(()=>Math.max(1,...(current.value?.nodes.map(n=>n.time ?? n.cost ?? 0) ?? [])));
</script>
<template>
  <SqlToolDialog :title="t.profile" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <pre class="sql-tool-code">{{text}}</pre>
    <div class="sql-tool-actions">
      <button class="btn btn-primary profile-estimate" :disabled="busy" @click="run(false)">{{i18n.studio.explain}}</button>
      <button class="btn btn-secondary" :disabled="busy" @click="confirmation=true">{{t.actualPlan}}</button>
      <label v-if="confirmation">{{t.confirmAnalyze}}
        <button class="btn btn-danger profile-actual" :disabled="busy" @click="run(true)">{{t.run}}</button>
      </label>
    </div>
    <div v-if="history.length" class="sql-tool-fields">
      <label>{{t.planHistory}}<select v-model="selected" class="form-select"><option v-for="(r,i) in history" :key="i" :value="i">{{r.actual?'Actual':'Estimate'}} · {{Math.round(r.elapsed)}} ms</option></select></label>
      <label>{{t.baseline}}<select v-model="baseline" class="form-select"><option :value="-1">—</option><option v-for="(r,i) in history" :key="i" :value="i">{{r.actual?'Actual':'Estimate'}} · {{Math.round(r.elapsed)}} ms</option></select></label>
    </div>
    <output v-if="current && prior">Δ {{Math.round(current.elapsed-prior.elapsed)}} ms</output>
    <table v-if="current" class="sql-tool-table plan-tree">
      <thead><tr><th>Plan</th><th>Cost</th><th>Rows</th><th>ms</th></tr></thead>
      <tbody><tr v-for="(node,i) in current.nodes" :key="i">
        <td :style="{paddingLeft:8+24*node.depth+'px'}">{{node.title}} <small>{{node.detail}}</small></td>
        <td>{{node.cost}}</td><td>{{node.rows}}</td>
        <td>{{node.time}}<meter v-if="node.cost || node.time" :value="node.time ?? node.cost" :max="peak" /></td>
      </tr></tbody>
    </table>
    <template #footer><button class="btn btn-secondary" @click="$emit('open',explain())">{{i18n.studio.openSql}}</button></template>
  </SqlToolDialog>
</template>
<style scoped>
.plan-tree small { color:var(--text-secondary); }
.plan-tree meter { display:block; min-width:6em; }
</style>
