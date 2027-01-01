<script setup lang="ts">
import {computed,nextTick,onMounted,ref,watch} from "vue";
import type {SqlObject} from "@/composables/useSqlSources";
import type {SqlProfile} from "@/utils/sourceTree";
import {useSqlTask} from "@/composables/useSqlTask";
import {useI18n} from "@/composables/useI18n";
import {joins,type Link} from "@/utils/sqlRelations";
import {joinPlan,type JoinStep,type GraphField} from "@/utils/sqlGraph";
import {requireFull,relationName} from "@/utils/sqlTools";
import SqlToolDialog from "./SqlToolDialog.vue";

const props=defineProps<{profile:SqlProfile; objects:SqlObject[]; selected?:SqlObject}>();
defineEmits<{close:[]; open:[sql:string]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel}=useSqlTask(props.profile);
const schemas=computed(()=>props.profile.engine==="sqlite"?[{schema:"main",name:"main",kind:"schema"}]:props.objects.filter(o=>o.kind==="schema"));
const schema=ref(props.selected?.schema ?? schemas.value[0]?.schema ?? "");
const tables=computed(()=>props.objects.filter(o=>o.kind==="table" && o.schema===schema.value));
const links=ref<Link[]>([]);
const canvas=ref<HTMLCanvasElement>();
const root=ref(props.selected?.kind==="table"?relationName(props.selected):"");
const steps=ref<JoinStep[]>([]);
const fields=ref<GraphField[]>([]);
const columns=ref<Record<string,string[]>>({});
const objects=computed(()=>{
  const map=new Map(tables.value.map(o=>[relationName(o),o]));
  for(const edge of links.value) for(const object of [edge.child,edge.parent]) if(!map.has(relationName(object))) map.set(relationName(object),object);
  return [...map.values()];
});
const rootTable=computed(()=>objects.value.find(o=>relationName(o)===root.value));
const selected=computed(()=>rootTable.value?[rootTable.value,...steps.value.map(step=>step.to)]:[]);
const options=computed(()=>{
  const keys=new Set(selected.value.map(relationName));
  return links.value.flatMap(link=>{
    const child=keys.has(relationName(link.child)),parent=keys.has(relationName(link.parent));
    return child!==parent?[{link,from:child?link.child:link.parent,to:child?link.parent:link.child,kind:"LEFT" as const}]:[];
  });
});
const sql=computed(()=>rootTable.value?joinPlan(props.profile.engine,rootTable.value,steps.value,fields.value):"");
const height=computed(()=>Math.max(160,Math.ceil(objects.value.length/4)*83));
const graphPage=ref(0);
const graphObjects=computed(()=>objects.value.slice(graphPage.value*80,graphPage.value*80+80));
const graphHeight=computed(()=>Math.min(1660,height.value));
async function load() {
  const object=schemas.value.find(o=>o.schema===schema.value);
  if (!object) return;
  await task(async send=>{
    const data=requireFull(await send({kind:"details",schema:object.schema,table:object.name,objectKind:"schema",objectId:object.id,section:"relations"}));
    links.value=joins(props.profile.engine,data.rows);
    if (!objects.value.some(o=>relationName(o)===root.value)) root.value=objects.value[0]?relationName(objects.value[0]):"";
  });
}
async function loadColumns() {
  await task(async send=>{
    for(const object of selected.value) {
      const key=relationName(object);
      if (columns.value[key]) continue;
      const data=requireFull(await send({kind:"columns",schema:object.schema,table:object.name}));
      columns.value[key]=data.rows.flatMap(row=>row[0] ?? []);
    }
  });
}
function add(index:number) {
  if (index>=0 && options.value[index]) steps.value.push(options.value[index]);
}
watch(root,()=>{steps.value=[]; fields.value=[];});
watch(schema,()=>{links.value=[]; root.value=""; graphPage.value=0; void load();});
watch([graphObjects,links],async ()=>{
  await nextTick();
  const element=canvas.value,ctx=element?.getContext("2d");
  if (!element || !ctx) return;
  const color=getComputedStyle(element);
  ctx.clearRect(0,0,element.width,element.height);
  ctx.lineWidth=1.5;
  ctx.font="13px sans-serif";
  const points=new Map(graphObjects.value.map((object,i)=>[relationName(object),{x:26+i%4*224,y:20+Math.floor(i/4)*83}]));
  for(const link of links.value) {
    const a=points.get(relationName(link.child)),b=points.get(relationName(link.parent));
    if (!a || !b) continue;
    ctx.strokeStyle=color.getPropertyValue("--accent").trim()||"#5898c8";
    ctx.beginPath();
    ctx.moveTo(a.x+105,a.y+32);
    ctx.bezierCurveTo(a.x+117,a.y+70,b.x+90,b.y+62,b.x+105,b.y+30);
    ctx.stroke();
  }
  for(const [name,{x,y}] of points) {
    ctx.fillStyle=color.getPropertyValue("--bg-tertiary").trim()||"#333";
    ctx.fillRect(x,y,202,34);
    ctx.fillStyle=color.getPropertyValue("--text-primary").trim()||"#fff";
    ctx.fillText(name,x+8,y+21,186);
  }
},{flush:"post",deep:true});
onMounted(load);
</script>
<template>
  <SqlToolDialog :title="t.diagram" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <div class="sql-tool-actions">
      <select v-model="schema" class="form-select" :disabled="busy"><option v-for="o in schemas" :key="o.schema">{{o.schema}}</option></select>
      <button class="btn btn-secondary" :disabled="busy" @click="load">{{i18n.sql.refresh}}</button>
      <button v-if="objects.length>80" class="toolbar-btn" :disabled="!graphPage" @click="graphPage--">‹</button>
      <button v-if="objects.length>80" class="toolbar-btn" :disabled="(graphPage+1)*80>=objects.length" @click="graphPage++">›</button>
    </div>
    <div class="graph"><canvas ref="canvas" width="930" :height="graphHeight" :aria-label="t.diagram" /></div>
    <ul class="edges">
      <li v-for="(link,i) in links" :key="i">{{relationName(link.child)}} ({{link.pairs.map(p=>p[0]).join(', ')}}) → {{relationName(link.parent)}} ({{link.pairs.map(p=>p[1]).join(', ')}})</li>
    </ul>
    <div class="sql-tool-fields">
      <label>FROM<select v-model="root" class="form-select"><option v-for="o in objects" :key="relationName(o)">{{relationName(o)}}</option></select></label>
      <label>{{t.joinAdd}}
        <select class="form-select" :disabled="!rootTable || !options.length" @change="e=>{const el=e.target as HTMLSelectElement;add(Number(el.value));el.value='-1';}">
          <option value="-1">—</option><option v-for="(op,i) in options" :key="i" :value="i">{{relationName(op.from)}} → {{relationName(op.to)}} · {{op.link.pairs.map(p=>p.join(' = ')).join(', ')}}</option>
        </select>
      </label>
      <template v-for="(step,i) in steps" :key="i">
        <label>{{relationName(step.to)}}<select v-model="step.kind" class="form-select"><option>LEFT</option><option>INNER</option></select></label>
        <button class="btn btn-secondary" @click="steps.splice(i)">×</button>
      </template>
    </div>
    <div class="sql-tool-actions">
      <button class="btn btn-secondary" :disabled="busy || !rootTable" @click="async()=>{await loadColumns();if(rootTable) fields.push({table:rootTable,column:'',aggregate:''});}">＋ {{i18n.studio.column}}</button>
      <template v-for="(field,i) in fields" :key="i">
        <select class="form-select" :value="relationName(field.table)" @change="e=>{field.table=selected.find(o=>relationName(o)===(e.target as HTMLSelectElement).value)!;field.column='';}">
          <option v-for="o in selected" :key="relationName(o)">{{relationName(o)}}</option>
        </select>
        <select v-model="field.column" class="form-select"><option value="">—</option><option v-for="c in columns[relationName(field.table)]" :key="c">{{c}}</option></select>
        <select v-model="field.aggregate" class="form-select" :aria-label="t.aggregate"><option value="">—</option><option v-for="name in ['COUNT','MIN','MAX','SUM','AVG']" :key="name">{{name}}</option></select>
        <button class="btn btn-secondary" @click="fields.splice(i,1)">×</button>
      </template>
    </div>
    <pre v-if="sql" class="sql-tool-code">{{sql}}</pre>
    <template #footer><button class="btn btn-primary" :disabled="!sql" @click="$emit('open',sql)">{{i18n.studio.openSql}}</button></template>
  </SqlToolDialog>
</template>
<style scoped>
.graph,.edges { max-height:27vh; overflow:auto; flex-shrink:0; }
.edges { max-height:8vh; margin:0; }
canvas { display:block; }
</style>
