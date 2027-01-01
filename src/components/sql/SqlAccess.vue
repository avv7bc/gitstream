<script setup lang="ts">
import {computed,onMounted,reactive,ref} from "vue";
import type {SqlObject,SqlRows} from "@/composables/useSqlSources";
import type {SqlProfile} from "@/utils/sourceTree";
import {accessSql,privileges,type AccessChange} from "@/utils/sqlAdmin";
import {objectKey} from "@/utils/sqlStudio";
import {quoteValue,relationName} from "@/utils/sqlTools";
import {useI18n} from "@/composables/useI18n";
import {useSqlTask} from "@/composables/useSqlTask";
import SqlToolDialog from "./SqlToolDialog.vue";
import SqlResultTable from "./SqlResultTable.vue";

const props=defineProps<{profile:SqlProfile; objects:SqlObject[]}>();
defineEmits<{close:[]; open:[sql:string]}>();
const {i18n}=useI18n();
const t=computed(()=>i18n.value.second);
const {task,busy,cancel,log}=useSqlTask(props.profile);
const roleList=ref<SqlRows>();
const view=ref("roles");
const confirm=ref("");
const password=ref("");
const usePassword=ref(false);
const passwordAction=computed(()=>usePassword.value && ["create","alter"].includes(d.action));
function clearPassword() {password.value="";usePassword.value=false;}
const selection=ref("");
const d=reactive<AccessChange>({action:"create",role:"",member:"",login:false,inherit:true,scope:"TABLE",schema:"public",
  right:"SELECT",policy:"",using:"",check:"",policyCommand:"ALL"});
const choices=computed(()=>props.objects.filter(o=>["table","function"].includes(o.kind)));
const sql=computed(()=>{
  try {
    const statement=accessSql({...d,object:choices.value.find(o=>objectKey(o)===selection.value)});
    return statement && passwordAction.value ? statement.replace(/;$/," PASSWORD '••••';"):statement;
  }
  catch {return "";}
});
const views:Record<string,string>={
  roles:"SELECT rolname,rolcanlogin,rolinherit,rolcreatedb,rolcreaterole FROM pg_catalog.pg_roles ORDER BY rolname",
  memberships:"SELECT pg_get_userbyid(roleid) AS role, pg_get_userbyid(member) AS member,admin_option FROM pg_catalog.pg_auth_members ORDER BY 1,2",
  policies:"SELECT schemaname,tablename,policyname,roles,cmd,qual,with_check FROM pg_catalog.pg_policies ORDER BY 1,2,3",
  defaults:"SELECT pg_get_userbyid(d.defaclrole) AS role,n.nspname,d.defaclobjtype,d.defaclacl FROM pg_catalog.pg_default_acl d LEFT JOIN pg_catalog.pg_namespace n ON n.oid=d.defaclnamespace",
};
const actions={
  create:"CREATE ROLE",alter:"ALTER ROLE",drop:"DROP ROLE",grantMember:"GRANT ROLE",revokeMember:"REVOKE ROLE",
  grant:"GRANT ON",revoke:"REVOKE ON",defaultGrant:"DEFAULT GRANT",defaultRevoke:"DEFAULT REVOKE",
  policy:"CREATE POLICY",dropPolicy:"DROP POLICY",enable:"ENABLE RLS",disable:"DISABLE RLS",
};
async function refresh() { await task(async send=>{roleList.value=await send({kind:"read",sql:views[view.value]});}); }
async function apply() {
  if (!sql.value || props.profile.readOnly || (d.action==="drop" && confirm.value!==d.role)) return;
  await task(async send=>{
    const statement=passwordAction.value
      ? sql.value.replace(/ PASSWORD '••••';$/,()=>" PASSWORD "+quoteValue("postgres",password.value)+";")
      : sql.value;
    await send({kind:"query",sql:statement});
    clearPassword();
    log.notify({kind:"success",title:i18n.value.sql.complete});
    roleList.value=await send({kind:"read",sql:views[view.value]});
  });
}
onMounted(refresh);
</script>

<template>
  <SqlToolDialog :title="t.access" :busy="busy" @close="$emit('close')" @cancel="cancel">
    <div class="sql-tool-actions">
      <button v-for="name in Object.keys(views)" :key="name" class="toolbar-btn" :disabled="busy"
        :aria-pressed="name===view" @click="view=name; refresh()">{{ name }}</button>
    </div>
    <SqlResultTable v-if="roleList" :result="roleList" structure />
    <fieldset v-if="!profile.readOnly" :disabled="busy" class="sql-tool-fields">
      <label>{{i18n.studio.actions}}<select v-model="d.action" class="form-select access-action" @change="confirm=''; clearPassword()"><option v-for="(label,key) in actions" :key="key" :value="key">{{label}}</option></select></label>
      <label v-if="!['enable','disable','dropPolicy'].includes(d.action)">{{i18n.studio.role}}<input v-model="d.role" list="sql-role-list" class="form-input access-role" /></label>
      <datalist id="sql-role-list"><option v-for="(entry,i) in view==='roles'?roleList?.rows:[]" :key="i" :value="entry[0] ?? ''"/></datalist>
      <template v-if="['create','alter'].includes(d.action)">
        <label><input v-model="d.login" type="checkbox" /> LOGIN</label>
        <label><input v-model="d.inherit" type="checkbox" /> INHERIT</label>
        <label><input v-model="usePassword" type="checkbox" /> PASSWORD</label>
        <label v-if="usePassword">PASSWORD<input v-model="password" class="form-input" type="password" autocomplete="new-password" /></label>
      </template>
      <label v-if="d.action.endsWith('Member')">MEMBER<input v-model="d.member" class="form-input" /></label>
      <template v-if="['grant','revoke','defaultGrant','defaultRevoke'].includes(d.action)">
        <label>ON<select v-model="d.scope" class="form-select" @change="d.right=privileges[d.scope][0]"><option v-for="scope in Object.keys(privileges)" :key="scope">{{scope}}</option></select></label>
        <label>{{i18n.studio.section.access}}<select v-model="d.right" class="form-select"><option v-for="right in privileges[d.scope]" :key="right">{{right}}</option></select></label>
        <label v-if="d.scope==='SCHEMA' || d.action.startsWith('default')">SCHEMA<input v-model="d.schema" class="form-input" /></label>
      </template>
      <label v-if="['policy','dropPolicy','enable','disable'].includes(d.action) || (['grant','revoke'].includes(d.action) && d.scope!=='SCHEMA')">
        {{t.objects}}<select v-model="selection" class="form-select"><option value="">—</option><option v-for="o in choices" :key="objectKey(o)" :value="objectKey(o)">{{ relationName(o)+(o.kind==='function'?'('+o.detail+')':'') }}</option></select>
      </label>
      <label v-if="['policy','dropPolicy'].includes(d.action)">POLICY<input v-model="d.policy" class="form-input" /></label>
      <template v-if="d.action==='policy'">
        <label>FOR<select v-model="d.policyCommand" class="form-select"><option v-for="key in ['ALL','SELECT','INSERT','UPDATE','DELETE']" :key="key">{{key}}</option></select></label>
        <label>USING<input v-model="d.using" class="form-input" /></label>
        <label>WITH CHECK<input v-model="d.check" class="form-input" /></label>
      </template>
      <label v-if="d.action==='drop'">{{i18n.studio.confirm.replace('{name}',d.role)}}<input v-model="confirm" class="form-input" /></label>
    </fieldset>
    <pre v-if="sql && !profile.readOnly" class="sql-tool-code">{{sql}}</pre>
    <template #footer>
      <button v-if="sql && !profile.readOnly && !passwordAction" class="btn btn-secondary" :disabled="busy" @click="$emit('open',sql)">{{i18n.studio.openSql}}</button>
      <button v-if="!profile.readOnly" class="btn btn-primary access-run" :disabled="busy || !sql || (passwordAction && !password) || (d.action==='drop' && confirm!==d.role)" @click="apply">{{t.run}}</button>
    </template>
  </SqlToolDialog>
</template>
