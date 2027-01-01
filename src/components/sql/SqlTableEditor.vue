<script setup lang="ts">
import { computed,ref,watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { showSqlToast } from "@/composables/useToast";
import type { SqlObject,SqlRows } from "@/composables/useSqlSources";
import type { SqlEngine } from "@/utils/sourceTree";
import { alterFields,alterPlan } from "@/utils/sqlAlter";
import { emptyField } from "@/utils/sqlStudio";
import SqlChange from "./SqlChange.vue";
import SqlTypeCombo from "./SqlTypeCombo.vue";

const props = defineProps<{ engine:SqlEngine; object:SqlObject; columns:SqlRows; disabled:boolean }>();
const emit = defineEmits<{ close:[]; submit:[sql:string,execute:boolean] }>();
const { i18n } = useI18n();
const t = computed(()=>i18n.value.studio);
const fields = ref(alterFields(props.engine,props.columns));
const plan = computed(()=>alterPlan(props.engine,props.object,fields.value));
watch(()=>plan.value?.risk, risk=>{
  if (risk) showSqlToast({kind:"warning",title:t.value.risk});
});
if (props.engine==="clickhouse") showSqlToast({kind:"warning",title:t.value.partial});
</script>

<template>
  <SqlChange :title="t.editTable+' · '+object.schema+'.'+object.name" :sql="plan?.sql ?? ''"
    :disabled="disabled || !plan" :confirm="plan?.risk ? object.name : undefined"
    @close="emit('close')" @submit="(s,run)=>emit('submit',s,run)">
    <div class="changes">
      <b>{{ t.identifier }}</b><b>{{ t.fieldType }}</b><b>{{ t.defaultValue }}</b><b>NOT NULL</b><span />
      <template v-for="(field,i) in fields" :key="i">
        <s v-if="field.before && (field.removed || field.name!==field.before.name || field.type!==field.before.type || field.initial!==field.before.initial || field.required!==field.before.required)">
          {{ field.before.name }} · {{ field.before.type }} {{ field.before.initial }} {{ field.before.required ? "NOT NULL" : "" }}
        </s>
        <input v-model="field.name" class="form-input alter-name" :disabled="field.removed" :aria-label="t.identifier" />
        <SqlTypeCombo v-model="field.type" class="alter-type" :engine="engine" :disabled="field.removed || (!!field.before && engine==='sqlite')" />
        <input v-model="field.initial" class="form-input" :disabled="field.removed || (!!field.before && engine!=='postgres')" :aria-label="t.defaultValue" />
        <input v-model="field.required" type="checkbox" aria-label="NOT NULL"
          :disabled="field.removed || engine==='clickhouse' || (!!field.before && engine==='sqlite')" />
        <button class="toolbar-btn" :title="field.removed ? t.reset : t.action.dropColumn"
          @click="field.before ? field.removed=!field.removed : fields.splice(i,1)">{{ field.removed ? '↶' : '×' }}</button>
      </template>
    </div>
    <button class="btn btn-secondary alter-add" @click="fields.push({...emptyField(engine),removed:false})">＋ {{ t.addField }}</button>
  </SqlChange>
</template>

<style scoped>
.changes { display:grid; grid-template-columns:repeat(3,minmax(7em,1fr)) max-content max-content; gap:5px; align-items:center; overflow:auto; }
.changes s { grid-column:1/-1; color:var(--text-secondary); }
</style>
