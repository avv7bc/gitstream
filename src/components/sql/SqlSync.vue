<script setup lang="ts">
import {computed,onMounted,ref,watch} from "vue";
import {invoke} from "@tauri-apps/api/core";
import type {SqlObject} from "@/composables/useSqlSources";
import {loadSources,type SqlNode,type SqlProfile,type TreeNode} from "@/utils/sourceTree";
import {useSqlTask} from "@/composables/useSqlTask";
import {useI18n} from "@/composables/useI18n";
import {catalogObjects,relationName,requireFull} from "@/utils/sqlTools";
import {identifier,isRelation,objectKey,qualified} from "@/utils/sqlStudio";
import {tableData} from "@/utils/sqlData";
import {alterFields,alterPlan} from "@/utils/sqlAlter";
import {readPages,type TextRow} from "@/utils/sqlTransfer";
import {compareRows,mapSchema,rowSync,schemaKey} from "@/utils/sqlSync";
import {splitScript} from "@/utils/sqlScript";
import SqlToolDialog from "./SqlToolDialog.vue";

const props=defineProps<{node:SqlNode; objects:SqlObject[]; selected?:SqlObject}>();
const emit=defineEmits<{close:[];open:[sql:string];changed:[]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.node.profile);
const leftProfile=props.node.profile;
function flattened(nodes:TreeNode[]):SqlNode[] {
  return nodes.flatMap(node=>node.type==="sql"?[node]:node.type==="folder"?flattened(node.children):[]);
}
const profiles=computed(()=>{
  try {return [props.node,...flattened(loadSources(localStorage.getItem("gitstream:repo-tree"))).filter(n=>n.id!==props.node.id)];}
  catch{return [props.node];}
});
const targetProfile=ref(props.node.id);
const destination=computed(()=>profiles.value.find(n=>n.id===targetProfile.value)?.profile ?? leftProfile);
const mode=ref<"rows"|"schema">("rows");
const catalogA=ref(props.objects);
const catalogB=ref(props.objects);
const left=ref(props.selected?objectKey(props.selected):"");
const right=ref("");
const schemaA=ref(props.selected?.schema ?? props.objects[0]?.schema ?? "");
const schemaB=ref("");
const keys=ref<string[]>([]);
const columns=ref<string[]>([]);
const edits=ref<{kind:string;label:string;sql:string;selected:boolean;expected?:number;details?:string}[]>([]);
const confirmation=ref("");
const tableA=computed(()=>catalogA.value.find(o=>objectKey(o)===left.value));
const tableB=computed(()=>catalogB.value.find(o=>objectKey(o)===right.value));
const schemas=(catalog:SqlObject[])=>[...new Set(catalog.map(o=>o.schema))];
const plan=computed(()=>edits.value.filter(c=>c.selected).map(c=>c.sql).filter(Boolean).join("\n"));
type Send=Parameters<Parameters<typeof task>[0]>[0];
async function catalog(profile:SqlProfile,send:Send) {
  const objects:SqlObject[]=[];
  for (;;) {
    const page=await send({kind:"objects",offset:objects.length},profile);
    const entries=catalogObjects(page);
    objects.push(...entries);
    if(!page.truncated || !entries.length) return objects;
  }
}
async function loadTarget() {
  edits.value=[];right.value="";schemaB.value="";
  await task(async send=>{catalogB.value=await catalog(destination.value,send);schemaB.value=schemas(catalogB.value)[0]??"";});
}
async function fields() {
  const a=tableA.value,b=tableB.value;
  edits.value=[];columns.value=[];keys.value=[];
  if(!a || !b || mode.value!=="rows") return;
  await task(async send=>{
    const names=requireFull(await send({kind:"columns",schema:b.schema,table:b.name},destination.value));
    const data=tableData(destination.value.engine,b,names);
    columns.value=data.names;
    keys.value=data.keys;
  });
}
watch([left,right,mode],fields);
watch(targetProfile,loadTarget);
watch([keys,schemaA,schemaB],()=>{edits.value=[];confirmation.value="";},{deep:true});
onMounted(()=>{if(props.objects.length>=1000)void task(async send=>{catalogA.value=await catalog(leftProfile,send);});});

async function readTable(send:Send,check:()=>void,profile:SqlProfile,object:SqlObject,names:string[]) {
  const rows:TextRow[]=[];
  const select="SELECT "+names.map(c=>identifier(profile.engine,c)).join(", ")+" FROM "+qualified(profile.engine,object);
  let bytes=0;
  for await(const page of readPages(select,profile.engine,sql=>send({kind:"read",sql},profile),check,keys.value)) {
    for(const row of page.rows) {
      bytes+=row.reduce((n,value)=>n+(value?.length ?? 0)+8,0);
      if(bytes>32*1024*1024 || rows.length>=100000) throw new RangeError("Comparison exceeds the client size limit");
      rows.push(row);
    }
  }
  return rows;
}

async function ddl(send:Send,profile:SqlProfile,object:SqlObject) {
  const report=requireFull(await send({kind:"details",schema:object.schema,table:object.name,objectKind:object.kind,objectId:object.id,section:"source"},profile));
  const body=report.rows.map(r=>r[0]??"").join("").trimEnd();
  if(profile.engine==="postgres" && ["view","materialized"].includes(object.kind)) {
    return `CREATE ${object.kind==="view"?"VIEW":"MATERIALIZED VIEW"} ${qualified("postgres",object)} AS\n${body}`;
  }
  return body;
}

async function compare() {
  confirmation.value="";
  edits.value=[];
  await task(async (send,check)=>{
    const dest=destination.value;
    if(mode.value==="rows") {
      const a=tableA.value,b=tableB.value;
      if(!a || !b || !columns.value.length)return;
      if(leftProfile.id===dest.id && objectKey(a)===objectKey(b))throw new Error(t.value.choose);
      const ameta=requireFull(await send({kind:"columns",schema:a.schema,table:a.name},leftProfile));
      const names=columns.value;
      if(names.some(c=>!ameta.rows.some(r=>r[0]===c)))throw new Error(t.value.keyMismatch);
      const leftRows=await readTable(send,check,leftProfile,a,names);
      const rightRows=await readTable(send,check,dest,b,names);
      const differences=compareRows(leftRows,rightRows,keys.value.map(k=>names.indexOf(k)));
      edits.value=differences.map(change=>{
        const sql=rowSync({engine:dest.engine,object:b,names,keys:keys.value},change);
        return {kind:change.kind,label:`${change.key} · ${change.sourceCount} → ${change.targetCount}`,sql,
          selected:!!sql&&change.kind!=="delete",expected:1,
          details:[change.to&&JSON.stringify(change.to),change.from&&JSON.stringify(change.from)].filter(Boolean).join(" → ")};
      });
    } else {
      const src=await catalog(leftProfile,send);
      const dst=await catalog(dest,send);
      const kinds=["table","view","materialized","function","procedure"];
      const a=src.filter(o=>o.schema===schemaA.value && kinds.includes(o.kind));
      const b=new Map(dst.filter(o=>o.schema===schemaB.value && kinds.includes(o.kind)).map(o=>[schemaKey(o),o]));
      const same=leftProfile.engine===dest.engine;
      const engine=dest.engine;
      const changes:typeof edits.value=[];
      for(const object of a) {
        const match=b.get(schemaKey(object));
        b.delete(schemaKey(object));
        const label=relationName(object);
        let definition="";
        if(same) {
          const raw=await ddl(send,leftProfile,object);
          definition=mapSchema(raw,engine,object.schema,schemaB.value);
          if(match && definition===await ddl(send,dest,match))continue;
        } else if (match) {
          const old=await send({kind:"columns",schema:match.schema,table:match.name},dest);
          const source=await send({kind:"columns",schema:object.schema,table:object.name},leftProfile);
          if(JSON.stringify(old.rows)===JSON.stringify(source.rows))continue;
        }
        let sql="";
        if(same && !match && definition) sql=definition.replace(/;$/,"")+";";
        if(same && match && object.kind==="function")sql=definition.replace(/;$/,"")+";";
        if(same && match && object.kind==="view" && engine==="postgres")sql=definition.replace(/^CREATE VIEW/,"CREATE OR REPLACE VIEW").replace(/;$/,"")+";";
        if(same && match && object.kind==="table") {
          const from=alterFields(engine,requireFull(await send({kind:"columns",schema:object.schema,table:object.name},leftProfile)));
          const to=alterFields(engine,requireFull(await send({kind:"columns",schema:match.schema,table:match.name},dest)));
          const targetByName=new Map(to.map(column=>[column.name,column]));
          const changesForTable=from.flatMap(field=>{
            const old=targetByName.get(field.name);
            if (old && engine==="sqlite") return [old];
            return [{...field,before:old?.before,initial:old && engine==="clickhouse"?old.initial:field.initial}];
          });
          sql=alterPlan(engine,match,[...changesForTable,...to.filter(column=>!from.some(next=>next.name===column.name))])?.sql ?? "";
        }
        changes.push({kind:match?"definition":"missing",label,sql,selected:!!sql&&!match,details:definition});
      }
      for(const object of b.values())changes.push({kind:"extra",label:relationName(object),sql:"",selected:false});
      edits.value=changes;
    }
  });
  if(!edits.value.length)log.notify({kind:"info",title:t.value.none});
}
async function apply() {
  if(!plan.value || destination.value.readOnly || confirmation.value!==t.value.applyTarget)return;
  await task(async send=>{
    const dest=destination.value;
    const transaction=dest.engine!=="clickhouse";
    const tab=crypto.randomUUID();
    const execute=(sql:string,open=false)=>send(transaction ? {kind:"session",tab,open,sql}:{kind:"query",sql},dest);
    try {
      if(transaction)await execute("BEGIN",true);
      else log.notify({kind:"warning",title:i18n.value.studio.partial});
      for(const change of edits.value.filter(row=>row.selected && row.sql)) {
        for(const step of splitScript(change.sql,dest.engine)) {
          const row=await execute(step.sql);
          if(transaction && change.expected!==undefined && row.affected!==change.expected)throw new Error(t.value.dataConflict);
        }
      }
      if(transaction)await execute("COMMIT");
      log.notify({kind:"success",title:i18n.value.sql.complete});
      edits.value=[];
      emit("changed");
    } finally {if(transaction)await invoke("sql_close_session",{id:dest.id,tab});}
  });
}
</script>

<template>
  <SqlToolDialog :title="t.sync" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <fieldset class="sql-tool-fields" :disabled="busy">
      <label>{{i18n.studio.actions}}<select v-model="mode" class="form-select"><option value="rows">{{t.rowsOnly}}</option><option value="schema">{{t.schemaOnly}}</option></select></label>
      <label>{{t.target}}<select v-model="targetProfile" class="form-select sync-profile"><option v-for="node in profiles" :key="node.id" :value="node.id">{{node.name}}</option></select></label>
      <template v-if="mode==='rows'">
        <label>{{t.source}}<select v-model="left" class="form-select sync-source"><option value="">—</option><option v-for="o in catalogA.filter(isRelation)" :key="objectKey(o)" :value="objectKey(o)">{{relationName(o)}}</option></select></label>
        <label>{{t.target}}<select v-model="right" class="form-select sync-target"><option value="">—</option><option v-for="o in catalogB.filter(o=>o.kind==='table')" :key="objectKey(o)" :value="objectKey(o)">{{relationName(o)}}</option></select></label>
      </template>
      <template v-else>
        <label>{{t.source}}<select v-model="schemaA" class="form-select"><option v-for="name in schemas(catalogA)" :key="name">{{name}}</option></select></label>
        <label>{{t.target}}<select v-model="schemaB" class="form-select"><option value="">—</option><option v-for="name in schemas(catalogB)" :key="name">{{name}}</option></select></label>
      </template>
    </fieldset>
    <div v-if="mode==='rows' && columns.length" class="sql-tool-actions">
      <strong>{{t.key}}</strong><label v-for="column in columns" :key="column"><input v-model="keys" type="checkbox" :value="column" :disabled="busy" /> {{column}}</label>
    </div>
    <table v-if="edits.length" class="sql-tool-table sync-results">
      <thead><tr><th>{{t.selectChanges}}</th><th>{{i18n.studio.actions}}</th><th>{{t.objects}}</th></tr></thead>
      <tbody><tr v-for="(change,i) in edits.slice(0,1000)" :key="i">
        <td><input v-model="change.selected" type="checkbox" :disabled="busy || !change.sql || destination.readOnly"/></td><td>{{change.kind}}</td><td>{{change.label}}
          <details v-if="change.details"><summary>{{t.preview}}</summary><pre class="sql-tool-code">{{change.details}}</pre></details>
        </td>
      </tr></tbody>
    </table>
    <pre v-if="plan" class="sql-tool-code">{{plan}}</pre>
    <label v-if="plan && !destination.readOnly" class="sql-tool-label">{{i18n.studio.confirm.replace('{name}',t.applyTarget)}}<input v-model="confirmation" class="form-input" /></label>
    <template #footer>
      <button class="btn btn-primary sync-compare" :disabled="busy || (mode==='rows'?(!left || !right):(!schemaA || !schemaB))" @click="compare">{{i18n.studio.compare}}</button>
      <button v-if="plan && destination.id===node.id" class="btn btn-secondary" :disabled="busy" @click="$emit('open',plan)">{{i18n.studio.openSql}}</button>
      <button v-if="plan && !destination.readOnly" class="btn btn-danger" :disabled="busy || confirmation!==t.applyTarget" @click="apply">{{t.applyTarget}}</button>
    </template>
  </SqlToolDialog>
</template>
