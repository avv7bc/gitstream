<script setup lang="ts">
import {computed,onMounted,ref} from "vue";
import type {SqlObject,SqlRows} from "@/composables/useSqlSources";
import type {SqlProfile} from "@/utils/sourceTree";
import {useSqlTask} from "@/composables/useSqlTask";
import {useI18n} from "@/composables/useI18n";
import {requireFull,relationName} from "@/utils/sqlTools";
import {identifier,valueSql} from "@/utils/sqlStudio";
import SqlToolDialog from "./SqlToolDialog.vue";
import SqlResultTable from "./SqlResultTable.vue";

const props=defineProps<{profile:SqlProfile; object?:SqlObject; mode:"maintain"|"migrate"}>();
const emit=defineEmits<{close:[];open:[sql:string];pragma:[sql:string];changed:[]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const original=ref("");
const definition=ref("");
const columns=ref<string[]>([]);
const retained=ref<string[]>([]);
const confirmation=ref("");
const report=ref<SqlRows>();
const indexes=ref<string[]>([]);
const journal=ref("WAL");
const operation=ref("integrity");
const foreign=ref(true);
const names={
  integrity:"PRAGMA quick_check", ties:"PRAGMA foreign_key_check", journal:"PRAGMA journal_mode",
  stats:"SELECT (SELECT page_count FROM pragma_page_count) AS pages, (SELECT page_size FROM pragma_page_size) AS page_size, (SELECT freelist_count FROM pragma_freelist_count) AS freelist",
  setJournal:"", vacuum:"VACUUM", analyze:"ANALYZE", reindex:"REINDEX", foreign:"",
};
const sql=computed(()=>{
  if (operation.value==="setJournal") return "PRAGMA journal_mode="+journal.value;
  if (operation.value==="foreign") return "PRAGMA foreign_keys="+(foreign.value?"ON":"OFF");
  return names[operation.value as keyof typeof names] ?? "";
});
const changes=computed(()=>["setJournal","vacuum","analyze","reindex","foreign"].includes(operation.value));
const preview=computed(()=>{
  const object=props.object;
  if (!object || !definition.value || !retained.value.length) return "";
  const table=identifier("sqlite",object.name);
  const fields=retained.value.map(name=>identifier("sqlite",name)).join(", ");
  return [
    "PRAGMA foreign_keys=OFF;","BEGIN IMMEDIATE;",
    "CREATE TABLE __new_table "+definition.value+";",
    `INSERT INTO __new_table (${fields}) SELECT ${fields} FROM ${table};`,
    `DROP TABLE ${table};`,`ALTER TABLE __new_table RENAME TO ${table};`,
    ...indexes.value,"PRAGMA foreign_key_check;","COMMIT;"
  ].join("\n");
});
async function load() {
  const object=props.object;
  if (!object) return;
  await task(async send=>{
    const value=valueSql("sqlite",object.name);
    const schema=requireFull(await send({kind:"read",sql:"SELECT type,sql FROM sqlite_schema WHERE tbl_name="+value+" AND sql IS NOT NULL ORDER BY type"}));
    const ddl=schema.rows.find(row=>row[0]==="table")?.[1] ?? "";
    const tail=ddl.match(/^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|'(?:[^']|'')*'|[^\s(]+)\s*(\([\s\S]*)$/i)?.[1];
    if (!tail) throw new Error(i18n.value.studio.missing);
    const result=requireFull(await send({kind:"columns",schema:object.schema,table:object.name}));
    original.value=ddl;
    definition.value=tail.replace(/;\s*$/,"");
    columns.value=result.rows.flatMap(row=>row[0] && row[5]==="0" ? [row[0]]:[]);
    retained.value=[...columns.value];
    indexes.value=schema.rows.flatMap(([kind,text])=>kind!=="table" && text ? [text+";"]:[]);
  });
}
async function run() {
  if (props.mode==="migrate") {
    const object=props.object;
    if (!object || !preview.value || confirmation.value!==object.name || props.profile.readOnly) return;
    await task(async send=>{
      const result=await send({kind:"migration",table:object.name,definition:definition.value,columns:retained.value,original:original.value});
      log.notify({kind:"success",title:i18n.value.sql.complete,text:t.value.rowsCopied+" "+result.affected});
      emit("changed");
      emit("close");
    });
  } else {
    if (!sql.value || (props.profile.readOnly && changes.value)) return;
    if (operation.value==="foreign") {
      emit("pragma",sql.value);
      log.notify({kind:"info",title:t.value.sqliteSession});
      emit("close");
      return;
    }
    await task(async send=>{
      report.value=await send({kind:changes.value?"query":"read",sql:sql.value});
      if (operation.value==="setJournal" && report.value.rows[0]?.[0]?.toUpperCase()!==journal.value) {
        log.notify({kind:"warning",title:i18n.value.sql.error,text:String(report.value.rows[0]?.[0])});
      } else if (changes.value) log.notify({kind:"success",title:i18n.value.sql.complete});
    });
  }
}
onMounted(()=>{if(props.mode==="migrate") void load();});
</script>

<template>
  <SqlToolDialog :title="t[mode]+(object?' · '+relationName(object):'')" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <template v-if="mode==='migrate' && object">
      <label class="sql-tool-label">{{t.sqliteDefinition}}<textarea v-model="definition" class="form-input sqlite-definition" rows="8" :disabled="busy" /></label>
      <div class="sql-tool-actions">
        <strong>{{t.retain}}</strong>
        <label v-for="name in columns" :key="name"><input v-model="retained" type="checkbox" :value="name" :disabled="busy"/> {{name}}</label>
      </div>
      <label class="sql-tool-label">{{i18n.studio.confirm.replace('{name}',object.name)}}<input v-model="confirmation" class="form-input sqlite-confirm" /></label>
      <pre class="sql-tool-code">{{preview}}</pre>
    </template>
    <template v-else>
      <fieldset class="sql-tool-fields" :disabled="busy">
        <label>{{i18n.studio.actions}}
          <select v-model="operation" class="form-select sqlite-command">
            <option value="integrity">quick_check</option><option value="ties">foreign_key_check</option><option value="stats">{{i18n.studio.size}}</option>
            <option value="journal">journal_mode</option>
            <template v-if="!profile.readOnly"><option value="setJournal">SET journal_mode</option><option value="foreign">SET foreign_keys</option><option value="vacuum">VACUUM</option>
              <option value="analyze">ANALYZE</option><option value="reindex">REINDEX</option></template>
          </select>
        </label>
        <label v-if="operation==='setJournal'">journal_mode<select v-model="journal" class="form-select"><option v-for="mode in ['WAL','DELETE','TRUNCATE','PERSIST','MEMORY','OFF']" :key="mode">{{mode}}</option></select></label>
        <label v-if="operation==='foreign'">foreign_keys<select v-model="foreign" class="form-select"><option :value="true">ON</option><option :value="false">OFF</option></select></label>
      </fieldset>
      <pre class="sql-tool-code">{{sql}}</pre>
      <SqlResultTable v-if="report" :result="report" structure />
    </template>
    <template #footer>
      <button v-if="mode==='maintain'" class="btn btn-secondary" :disabled="busy" @click="$emit('open',sql)">{{i18n.studio.openSql}}</button>
      <button class="btn btn-primary sqlite-run" :disabled="busy || (mode==='migrate' && (!preview || confirmation!==object?.name))" @click="run">{{t.run}}</button>
    </template>
  </SqlToolDialog>
</template>
