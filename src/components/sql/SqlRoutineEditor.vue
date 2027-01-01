<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from "vue";
import {invoke} from "@tauri-apps/api/core";
import type {SqlObject,SqlRows} from "@/composables/useSqlSources";
import type {SqlProfile} from "@/utils/sourceTree";
import {useI18n} from "@/composables/useI18n";
import {useSqlTask} from "@/composables/useSqlTask";
import {routineDeclaration,routineDiff} from "@/utils/sqlRoutine";
import {requireFull,relationName} from "@/utils/sqlTools";
import {identifier,qualified} from "@/utils/sqlStudio";
import {splitScript} from "@/utils/sqlScript";
import SqlToolDialog from "./SqlToolDialog.vue";
import SqlResultTable from "./SqlResultTable.vue";

const props=defineProps<{profile:SqlProfile; object:SqlObject}>();
const emit=defineEmits<{close:[];open:[sql:string];changed:[]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const panel=ref<"editor"|"dep"|"debug">("editor");
const baseline=ref("");
const header=ref("");
const args=ref<string[]>([]);
const suffix=ref("");
const dependencies=ref<SqlRows>();
const declaration=ref("");
const lang=ref("");
const volatility=ref("");
const initialVolatility=ref("");
const security=ref(false);
const initialSecurity=ref(false);
const debugSchema=ref("");
const debugId=ref<number>();
const debugLine=ref(-1);
const targetPid=ref(0);
const debugPoint=ref<SqlRows>();
const frames=ref<SqlRows>();
const variables=ref<SqlRows>();
const debugSource=ref("");
const debugTab=crypto.randomUUID();
const originalArgs=ref<string[]>([]);
const source=computed(()=>header.value+args.value.join(", ")+suffix.value);
const identity=computed(()=>`${props.object.kind==="function"?"FUNCTION":"PROCEDURE"} ${qualified("postgres",props.object)}(${declaration.value})`);
const properties=computed(()=>{
  const options=[];
  if (volatility.value!==initialVolatility.value) options.push(volatility.value);
  if (security.value!==initialSecurity.value) options.push("SECURITY "+(security.value?"DEFINER":"INVOKER"));
  return options.length?`ALTER ${identity.value} ${options.join(" ")};`:"";
});
const plan=computed(()=>[source.value!==baseline.value?source.value.trimEnd().replace(/;$/,"")+";":"",properties.value].filter(Boolean).join("\n"));
const diff=computed(()=>routineDiff(baseline.value,source.value));
const oid=props.object.id;
function closeSession() {
  debugId.value=undefined;
  debugPoint.value=frames.value=variables.value=undefined;
  debugSource.value="";
  void invoke("sql_close_session",{id:props.profile.id,tab:debugTab});
}
async function load() {
  if (!oid) return;
  await task(async send=>{
    const report=requireFull(await send({kind:"details",schema:props.object.schema,table:props.object.name,objectKind:props.object.kind,objectId:oid,section:"source"}));
    const definition=report.rows.map(r=>r[0] ?? "").join("");
    const parsed=routineDeclaration(definition);
    baseline.value=definition;
    header.value=parsed.prefix;
    suffix.value=parsed.suffix;
    args.value=[...parsed.args];
    originalArgs.value=[...parsed.args];
    const meta=await send({kind:"read",sql:`SELECT oidvectortypes(p.proargtypes),l.lanname,p.provolatile,p.prosecdef,
       (SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pldbgapi')
       FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=${oid}`});
    const [signature,language,behavior,definer,extension]=meta.rows[0] ?? [];
    declaration.value=signature ?? "";
    lang.value=language ?? "";
    initialVolatility.value=volatility.value=behavior==="i"?"IMMUTABLE":behavior==="s"?"STABLE":"VOLATILE";
    initialSecurity.value=security.value=definer==="t";
    debugSchema.value=extension ?? "";
  });
}
async function deps() {
  if (!oid) return;
  await task(async send=>{
    dependencies.value=await send({kind:"read",sql:`SELECT 'requires' AS direction,pg_describe_object(refclassid,refobjid,refobjsubid) AS object,deptype
      FROM pg_depend WHERE classid='pg_proc'::regclass AND objid=${oid}
      UNION ALL SELECT 'used by',pg_describe_object(classid,objid,objsubid),deptype
      FROM pg_depend WHERE refclassid='pg_proc'::regclass AND refobjid=${oid} ORDER BY 1,2`});
  });
}
function sameSignature() {
  const prefix=(arg:string)=>arg.split(/\s+DEFAULT\s+/i)[0].trim();
  return args.value.length===originalArgs.value.length && args.value.every((arg,i)=>prefix(arg)===prefix(originalArgs.value[i]));
}
async function apply() {
  if (props.profile.readOnly || !plan.value || !sameSignature()) return;
  await task(async send=>{
    const tab=crypto.randomUUID();
    try {
      await send({kind:"session",tab,open:true,sql:"BEGIN"});
      const current=requireFull(await send({kind:"session",tab,open:false,sql:`SELECT pg_get_functiondef(${oid})`}));
      if (current.rows[0]?.[0]!==baseline.value) throw new Error(t.value.dataConflict);
      for (const step of splitScript(plan.value,"postgres")) await send({kind:"session",tab,open:false,sql:step.sql});
      await send({kind:"session",tab,open:false,sql:"COMMIT"});
    } finally { await invoke("sql_close_session",{id:props.profile.id,tab}); }
    log.notify({kind:"success",title:i18n.value.sql.complete});
    emit("changed");
    emit("close");
  });
}
function call(name:string,args:string,from=false) {
  return `SELECT ${from?"* FROM ":""}${identifier("postgres",debugSchema.value)}.${name}(${args})`;
}
type Send=Parameters<Parameters<typeof task>[0]>[0];
function session(send:Send,sql:string,open=false) {
  return send({kind:"session",tab:debugTab,open,sql});
}
async function snapshot(send:Send,id:number,context:SqlRows) {
  debugPoint.value=context;
  if (!context.rows[0]?.[0] || context.rows[0][0]==="0") {closeSession();return;}
  const frameOid=Number(context.rows[0][0]);
  frames.value=await session(send,call("pldbg_get_stack",String(id),true));
  variables.value=await session(send,call("pldbg_get_variables",String(id),true));
  if (Number.isSafeInteger(frameOid) && frameOid>0) debugSource.value=(await session(send,call("pldbg_get_source",`${id},${frameOid}::oid`))).rows[0]?.[0] ?? "";
}
async function attach() {
  if (!Number.isSafeInteger(targetPid.value) || targetPid.value<=0 || !Number.isSafeInteger(debugLine.value) || debugLine.value< -1 || !oid || !debugSchema.value) return;
  const attached=await task(async send=>{
    const listener=await session(send,call("pldbg_create_listener",""),true);
    const id=Number(listener.rows[0]?.[0]);
    if (!Number.isSafeInteger(id) || id<0) throw new Error(t.value.debugHint);
    const registered=await session(send,call("pldbg_set_global_breakpoint",`${id},${oid}::oid,${debugLine.value},${targetPid.value}`));
    if (registered.rows[0]?.[0]!=="t") throw new Error(t.value.debugHint);
    await session(send,call("pldbg_wait_for_target",String(id)));
    debugId.value=id;
    await snapshot(send,id,await session(send,call("pldbg_wait_for_breakpoint",String(id),true)));
    return true;
  });
  if (!attached) closeSession();
}
async function step(name:"step_into"|"step_over"|"continue"|"abort_target") {
  const id=debugId.value;
  if (id===undefined) return;
  const done=await task(async send=>{
    const context=await session(send,call("pldbg_"+name,String(id),true));
    if (name==="abort_target") closeSession();
    else await snapshot(send,id,context);
    return true;
  });
  if (!done) closeSession();
}
onMounted(load);
onUnmounted(closeSession);
</script>

<template>
  <SqlToolDialog :title="t.routines+' · '+relationName(object)" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <div class="sql-tool-actions">
      <button class="toolbar-btn" :disabled="busy" :aria-pressed="panel==='editor'" @click="panel='editor'">{{i18n.studio.openSql}}</button>
      <button class="toolbar-btn" :disabled="busy" :aria-pressed="panel==='dep'" @click="panel='dep'; deps()">{{t.dep}}</button>
      <button v-if="lang==='plpgsql' && !profile.readOnly" class="toolbar-btn" :disabled="busy" :aria-pressed="panel==='debug'" @click="panel='debug'">{{t.debug}}</button>
    </div>
    <template v-if="panel==='editor'">
      <div class="sql-tool-fields">
        <label v-for="(_,index) in args" :key="index">{{i18n.studio.arguments}} {{index+1}}<input v-model="args[index]" class="form-input routine-signature" :disabled="busy || profile.readOnly" /></label>
        <label v-if="object.kind==='function'">VOLATILITY<select v-model="volatility" class="form-select" :disabled="busy || profile.readOnly"><option>VOLATILE</option><option>STABLE</option><option>IMMUTABLE</option></select></label>
        <label>SECURITY<select v-model="security" class="form-select" :disabled="busy || profile.readOnly"><option :value="false">INVOKER</option><option :value="true">DEFINER</option></select></label>
      </div>
      <label class="sql-tool-label">{{t.edited}}<textarea v-model="suffix" rows="10" class="form-input routine-definition" :readonly="profile.readOnly || busy" /></label>
      <pre v-if="diff || properties" class="sql-tool-code">{{diff}}<template v-if="properties">{{'\n'+properties}}</template></pre>
    </template>
    <SqlResultTable v-else-if="panel==='dep' && dependencies" :result="dependencies" structure />
    <template v-else-if="panel==='debug'">
      <p>{{t.debugHint}}</p>
      <div class="sql-tool-fields">
        <label>PID<input v-model.number="targetPid" type="number" min="1" class="form-input" :disabled="busy || debugId!==undefined"/></label>
        <label>{{t.line}}<input v-model.number="debugLine" type="number" min="-1" class="form-input" :disabled="busy || debugId!==undefined"/></label>
      </div>
      <div class="sql-tool-actions">
        <button class="btn btn-primary" :disabled="busy || !debugSchema || debugId!==undefined || targetPid<=0" @click="attach">Attach</button>
        <button v-for="name in ['step_into','step_over','continue','abort_target'] as const" :key="name" class="btn btn-secondary" :disabled="busy || debugId===undefined" @click="step(name)">{{name.replaceAll('_',' ')}}</button>
        <button v-if="debugId!==undefined" class="btn btn-secondary" :disabled="busy" @click="closeSession">Detach</button>
      </div>
      <pre v-if="debugSource" class="sql-tool-code"><template v-for="(line,index) in debugSource.split('\n')" :key="index">{{debugPoint?.rows[0]?.[1]===String(index+1)?'▶ ':'  '}}{{index+1}} {{line}}{{'\n'}}</template></pre>
      <SqlResultTable v-if="frames" :result="frames" structure />
      <SqlResultTable v-if="variables" :result="variables" structure />
    </template>
    <template v-if="panel==='editor'" #footer>
      <button class="btn btn-secondary" :disabled="busy || !baseline" @click="$emit('open',plan || baseline)">{{i18n.studio.openSql}}</button>
      <button v-if="!profile.readOnly" class="btn btn-primary routine-save" :disabled="busy || !plan || !sameSignature()" @click="apply">{{i18n.studio.apply}}</button>
    </template>
  </SqlToolDialog>
</template>
