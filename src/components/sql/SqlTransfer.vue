<script setup lang="ts">
import {computed,ref,watch} from "vue";
import {save} from "@tauri-apps/plugin-dialog";
import {invoke} from "@tauri-apps/api/core";
import type {SqlObject,SqlRows} from "@/composables/useSqlSources";
import type {SqlProfile} from "@/utils/sourceTree";
import {useSqlTask} from "@/composables/useSqlTask";
import {useI18n} from "@/composables/useI18n";
import {requireFull,relationName} from "@/utils/sqlTools";
import {isRelation,objectKey,qualified} from "@/utils/sqlStudio";
import {fileRows,insertRowsSql,readPages,type TextRow} from "@/utils/sqlTransfer";
import {tableData} from "@/utils/sqlData";
import {nullMarkers} from "@/utils/sqlRows";
import SqlToolDialog from "./SqlToolDialog.vue";

const props=defineProps<{profile:SqlProfile; objects:SqlObject[]; selected?:SqlObject; query?:string}>();
const emit=defineEmits<{close:[]; changed:[]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const engine=props.profile.engine;
const objects=computed(()=>props.objects.filter(isRelation));
const selected=ref(props.selected?objectKey(props.selected):"");
const table=computed(()=>objects.value.find(o=>objectKey(o)===selected.value));
const direction=ref<"import"|"export">(props.profile.readOnly || props.query && !props.selected ? "export":"import");
const format=ref<"csv"|"json"|"xlsx">("csv");
const useQuery=ref(false);
const file=ref<File>();
const header=ref<TextRow>();
const sample=ref<TextRow[]>([]);
const mapping=ref<string[]>([]);
const fields=ref<string[]>([]);
const encoding=ref("utf-8");
const delimiter=ref(",");
const marker=ref<string>(nullMarkers[0]);
const resume=ref(false);
const failRows=ref<{row:number;error:string}[]>([]);
const copied=ref(0);
const formats=["csv","json","xlsx"] as const;
const sql=computed(()=>useQuery.value && props.query ? props.query : table.value ? "SELECT * FROM "+qualified(engine,table.value) : "");
watch([file,delimiter,encoding,marker,format,selected],()=>{header.value=undefined; sample.value=[]; mapping.value=[];});
async function preview() {
  const source=file.value,object=table.value;
  if (!source || !object) return;
  await task(async (send,check)=>{
    const meta=requireFull(await send({kind:"columns",schema:object.schema,table:object.name}));
    fields.value=tableData(engine,object,meta).names.filter(name=>{
      const c=meta.rows.find(r=>r[0]===name);
      return engine!=="sqlite" || c?.[5]==="0";
    });
    let head:TextRow|undefined;
    const records:TextRow[]=[];
    for await(const row of fileRows(source,format.value,delimiter.value,encoding.value,marker.value,check)) {
      if(!head) {head=row;continue;}
      records.push(row);
      if(records.length===8)break;
    }
    if(!head || !records.length)throw new Error(i18n.value.studio.invalidCsv);
    header.value=head;
    sample.value=records;
    mapping.value=head.map(name=>name&&fields.value.includes(name)?name:"");
  });
}
const mapped=computed(()=>mapping.value.map((name,index)=>({name,index})).filter(c=>c.name));
const usable=computed(()=>mapped.value.length>0&&new Set(mapped.value.map(c=>c.name)).size===mapped.value.length);
async function load() {
  const source=file.value,object=table.value,columnMap=mapped.value;
  if(!source || !object || !header.value || !usable.value || props.profile.readOnly) return;
  copied.value=0;
  failRows.value=[];
  await task(async (send,check)=>{
    const tab=crypto.randomUUID();
    const transaction=engine!=="clickhouse";
    const errors:{row:number;error:string}[]=[];
    let failed=0,inserted=0,index=0,batch:{n:number;values:TextRow}[]=[],bytes=0;
    const statement=(rows:TextRow[])=>insertRowsSql(engine,object,columnMap.map(c=>c.name),rows);
    const execute=(sql:string,open=false)=>send(transaction ? {kind:"session",tab,open,sql}:{kind:"query",sql});
    const saveError=(n:number,error:unknown)=>{
      failed++;
      if(errors.length<100)errors.push({row:n,error:String(error)});
    };
    async function flush() {
      if(!batch.length)return;
      const rows=batch;
      batch=[];bytes=0;
      if(!resume.value) {
        await execute(statement(rows.map(row=>row.values)));
        inserted+=rows.length;
        return;
      }
      if(transaction) await execute("SAVEPOINT gs_import");
      try {
        await execute(statement(rows.map(row=>row.values)));
        inserted+=rows.length;
      } catch(error) {
        check();
        if(!transaction || String(error).startsWith("SSH: ")) throw error;
        await execute("ROLLBACK TO gs_import");
        for (const row of rows) {
          await execute("SAVEPOINT gs_row");
          try {await execute(statement([row.values]));inserted++;}
          catch (error) { check(); await execute("ROLLBACK TO gs_row");saveError(row.n,error);}
          await execute("RELEASE gs_row");
        }
      }
      if(transaction) await execute("RELEASE gs_import");
    }
    try {
      if(transaction)await execute("BEGIN",true);
      else log.notify({kind:"warning",title:i18n.value.studio.partial});
      for await(const row of fileRows(source,format.value,delimiter.value,encoding.value,marker.value,check)) {
        if(++index===1)continue;
        if(row.length!==header.value?.length && (format.value!=="xlsx" || row.length>(header.value?.length ?? 0))) {
          if(!resume.value)throw new Error(`${i18n.value.studio.invalidCsv} · ${index}`);
          saveError(index,i18n.value.studio.invalidCsv);continue;
        }
        const values=columnMap.map(c=>row[c.index] ?? null);
        const size=new TextEncoder().encode(statement([values])).length;
        if(size>768*1024) {
          if(!resume.value)throw new RangeError("SQL row exceeds import limit");
          saveError(index,"Row exceeds import limit");continue;
        }
        if(batch.length>=200 || bytes+size>768*1024) await flush();
        batch.push({n:index,values});bytes+=size;
      }
      await flush();
      if(transaction)await execute("COMMIT");
      copied.value=inserted;failRows.value=errors;
      log.notify({kind:failed?"warning":"success",title:i18n.value.sql.complete,text:`${t.value.rowsCopied} ${inserted} · ${i18n.value.sql.error} ${failed}`});
      emit("changed");
    } finally { if(transaction)await invoke("sql_close_session",{id:props.profile.id,tab}); }
  });
}
async function exportData() {
  const query=sql.value;
  if(!query)return;
  await task(async (send,check)=>{
    if(format.value==="csv") {
      const path=await save({defaultPath:"data.csv",filters:[{name:"CSV",extensions:["csv"]}]});
      if(!path)return;
      const outcome=await send({kind:"export",sql:query,path,marker:marker.value,delimiter:delimiter.value,encoding:encoding.value});
      log.notify({kind:"success",title:i18n.value.sql.exported,text:String(outcome.affected)});
      return;
    }
    const get=(sql:string)=>send({kind:"read",sql});
    const order=table.value && !useQuery.value?tableData(engine,table.value,requireFull(await send({kind:"columns",schema:table.value.schema,table:table.value.name}))).keys:[];
    const records:TextRow[]=[];
    let names:SqlRows["columns"]=[];
    let bytes=0;
    for await(const page of readPages(query,engine,get,check,order)) {
      names=page.columns;
      for(const row of page.rows) {
        bytes+=row.reduce((n,value)=>n+(value?.length ?? 0)+8,0);
        if(bytes>32*1024*1024 || records.length>=100000)throw new RangeError("JSON/XLSX export exceeds the client size limit");
        records.push(row);
      }
    }
    if(format.value==="json") {
      const path=await save({defaultPath:"data.json",filters:[{name:"JSON",extensions:["json"]}]});
      if (!path) return;
      await invoke("sql_write_csv",{path,contents:JSON.stringify([names.map(c=>c.name),...records])});
    } else {
      const {default:writeXlsx}=await import("write-excel-file/browser");
      await writeXlsx([names.map(c=>c.name),...records]).toFile("data.xlsx");
    }
    log.notify({kind:"success",title:i18n.value.sql.exported,text:String(records.length)});
  });
}
</script>

<template>
  <SqlToolDialog :title="t.transfer" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <fieldset class="sql-tool-fields" :disabled="busy">
      <label>{{i18n.studio.actions}}<select v-model="direction" class="form-select"><option v-if="!profile.readOnly" value="import">{{t.import}}</option><option value="export">{{t.export}}</option></select></label>
      <label>{{t.objects}}<select v-model="selected" class="form-select transfer-table"><option value="">—</option><option v-for="o in objects.filter(o=>direction==='export'||o.kind==='table')" :key="objectKey(o)" :value="objectKey(o)">{{relationName(o)}}</option></select></label>
      <label>Format<select v-model="format" class="form-select transfer-format"><option v-for="kind in formats" :key="kind">{{kind}}</option></select></label>
      <label v-if="query && direction==='export'"><input v-model="useQuery" type="checkbox" /> {{i18n.sql.query}}</label>
      <template v-if="direction==='import'">
        <label>{{t.path}}<input type="file" :accept="'.'+format" @change="e=>file=(e.target as HTMLInputElement).files?.[0]" /></label>
        <label v-if="format!=='xlsx'">{{t.encoding}}<select v-model="encoding" class="form-select"><option>utf-8</option><option>windows-1251</option><option>windows-1252</option><option>utf-16le</option></select></label>

        <label><input v-model="resume" type="checkbox" /> {{t.continueErrors}}</label>
      </template>
      <label v-if="format==='csv'">{{t.delimiter}}<select v-model="delimiter" class="form-select"><option>,</option><option>;</option><option :value="'\t'">TAB</option></select></label>
      <label v-if="format==='csv' && direction==='export'">{{t.encoding}}<select v-model="encoding" class="form-select"><option>utf-8</option><option>windows-1251</option><option>windows-1252</option></select></label>
      <label v-if="format==='csv'">NULL<select v-model="marker" class="form-select"><option v-for="m in nullMarkers" :key="m">{{m}}</option></select></label>
    </fieldset>
    <template v-if="direction==='import'">
      <button class="btn btn-secondary transfer-preview" :disabled="busy || !file || table?.kind!=='table'" @click="preview">{{t.preview}}</button>
      <table v-if="header" class="sql-tool-table">
        <thead><tr><th v-for="(value,i) in header" :key="i">{{value ?? i+1}}<select v-model="mapping[i]" class="form-select" :disabled="busy" :aria-label="t.mapping"><option value="">{{t.reject}}</option><option v-for="field in fields" :key="field">{{field}}</option></select></th></tr></thead>
        <tbody><tr v-for="(row,i) in sample" :key="i"><td v-for="(cell,j) in row" :key="j">{{cell ?? "NULL"}}</td></tr></tbody>
      </table>
      <output v-if="copied">{{t.rowsCopied}} · {{copied}}</output>
      <table v-if="failRows.length" class="sql-tool-table"><tbody><tr v-for="row in failRows" :key="row.row"><td>{{row.row}}</td><td>{{row.error}}</td></tr></tbody></table>
    </template>
    <template #footer>
      <button v-if="direction==='import'" class="btn btn-primary transfer-run" :disabled="busy || !usable || profile.readOnly" @click="load">{{t.import}}</button>
      <button v-else class="btn btn-primary" :disabled="busy || !sql" @click="exportData">{{t.export}}</button>
    </template>
  </SqlToolDialog>
</template>
