<script setup lang="ts">
import {computed,ref} from "vue";
import {open,save} from "@tauri-apps/plugin-dialog";
import type {SqlProfile} from "@/utils/sourceTree";
import {useI18n} from "@/composables/useI18n";
import {useSqlTask} from "@/composables/useSqlTask";
import {sqlId,quoteValue} from "@/utils/sqlTools";
import SqlToolDialog from "./SqlToolDialog.vue";

const props=defineProps<{profile:SqlProfile}>();
const emit=defineEmits<{close:[]; open:[profile:SqlProfile]}>();
function openTarget() {
  const replacement=props.profile.engine==="sqlite"?{path:target.value}:{database:target.value};
  emit("open",{...props.profile,...replacement,id:crypto.randomUUID(),savedPassword:false});
}
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const restore=ref(false);
const path=ref("");
const target=ref("");
const disk=ref("backups");
const completed=ref(false);
const ch=props.profile.engine==="clickhouse";
const sqlite=props.profile.engine==="sqlite";
const local=!ch && !(sqlite && props.profile.ssh);
const sql=computed(()=>{
  if (!ch || !path.value.trim() || !disk.value.trim() || !props.profile.database ||
      (restore.value && (!target.value.trim() || target.value===props.profile.database))) return "";
  const storage=`Disk(${quoteValue("clickhouse",disk.value)}, ${quoteValue("clickhouse",path.value)})`;
  const database=sqlId("clickhouse",props.profile.database);
  return restore.value
    ? `RESTORE DATABASE ${database} AS ${sqlId("clickhouse",target.value)} FROM ${storage};`
    : `BACKUP DATABASE ${database} TO ${storage};`;
});
async function choose(to=false) {
  try {
    const ext=sqlite?"sqlite":"dump";
    const pathFound=restore.value&&!to
      ? await open({filters:[{name:ext,extensions:[ext,...(sqlite?["db","sqlite3"]:[])]}]})
      : await save({defaultPath:to?"restored.sqlite":(props.profile.database ?? "backup")+"."+ext});
    if (pathFound) {
      if (to) target.value=pathFound;
      else path.value=pathFound;
    }
  } catch(error) { log.notify({kind:"error",title:i18n.value.sql.error,text:String(error)}); }
}
async function run() {
  completed.value=false;
  await task(async send=>{
    const report=await send(ch?{kind:"query",sql:sql.value}:{kind:"backup",path:path.value,restore:restore.value,target:target.value});
    if (ch && report.rows[0]?.[1] && !["BACKUP_CREATED","RESTORED"].includes(report.rows[0][1])) throw new Error(report.rows[0].join(" · "));
    completed.value=restore.value;
    log.notify({kind:"success",title:i18n.value.sql.complete,text:restore.value?target.value:path.value});
  });
}
</script>

<template>
  <SqlToolDialog :title="t.backup+' / '+t.restore" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <fieldset :disabled="busy" class="sql-tool-fields">
      <label>{{ t.run }}
        <select v-model="restore" class="form-select" @change="path=''; target=''; completed=false">
          <option :value="false">{{t.backup}}</option>
          <option :value="true" :disabled="profile.readOnly">{{t.restore}}</option>
        </select>
      </label>
      <label v-if="ch">Disk<input v-model="disk" class="form-input" /></label>
      <label>{{ t.path }}<input v-model="path" class="form-input backup-path" @input="completed=false" /></label>
      <button v-if="local" class="btn btn-secondary" @click="choose()">{{t.selectFile}}</button>
      <label v-if="restore">{{sqlite?t.path:t.targetDb}}<input v-model="target" class="form-input backup-target" @input="completed=false" /></label>
      <button v-if="restore && sqlite && local" class="btn btn-secondary" @click="choose(true)">{{t.selectFile}}</button>
    </fieldset>
    <pre v-if="sql" class="sql-tool-code">{{sql}}</pre>
    <template #footer>
      <button class="btn btn-primary backup-run" :disabled="busy || (ch && profile.readOnly) || !path.trim() || (restore && !target.trim()) || (ch && !sql)" @click="run">{{restore?t.restore:t.backup}}</button>
      <button v-if="completed" class="btn btn-secondary" @click="openTarget">{{t.openTarget}}</button>
    </template>
  </SqlToolDialog>
</template>
