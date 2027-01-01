<script setup lang="ts">
import { computed,ref } from "vue";
import { useI18n } from "@/composables/useI18n";
import { editableRow,gridChanges,type GridDraft } from "@/utils/sqlData";
import SqlChange from "./SqlChange.vue";

const props = defineProps<{ draft:GridDraft; disabled:boolean }>();
const emit = defineEmits<{ reset:[]; apply:[sql:string,execute:boolean] }>();
const { i18n } = useI18n();
const review = ref(false);
const title = computed(() => i18n.value.studio.changes+" · "+props.draft.data.object.name);
const sql = computed(() => gridChanges(props.draft));
const deletion = computed(() => props.draft.rows.some(row=>row.remove));
function addRow() {
  props.draft.rows.unshift({remove:false,values:props.draft.data.names.map(()=>undefined)});
}
</script>

<template>
  <div class="grid-tools">
    <strong>{{ title }}</strong>
    <button class="btn btn-secondary grid-add" @click="addRow">＋ {{ i18n.studio.addRow }}</button>
    <button class="btn btn-secondary" @click="emit('reset')">{{ i18n.studio.reset }}</button>
    <button class="btn btn-primary grid-review" :disabled="!sql || disabled" @click="review=true">{{ i18n.studio.review }}</button>
  </div>
  <div class="edit-grid">
    <table>
      <thead><tr><th>{{ i18n.studio.delete }}</th><th v-for="name in draft.data.names" :key="name">{{ name }}</th></tr></thead>
      <tbody>
        <tr v-for="(row,i) in draft.rows" :key="i" :class="{removed:row.remove}">
          <template v-if="!row.original || editableRow(draft.data,row.original)">
            <td>
              <input v-if="row.original" v-model="row.remove" type="checkbox" :aria-label="i18n.studio.delete" />
              <button v-else class="toolbar-btn" @click="draft.rows.splice(i,1)">×</button>
            </td>
            <td v-for="(value,j) in row.values" :key="j" :class="{changed:row.original?.[j]!==value}">
              <textarea rows="1" :value="value ?? ''" :placeholder="value === null ? 'NULL' : value === undefined ? 'DEFAULT' : ''"
                :aria-label="draft.data.names[j]" class="sql-field" :disabled="row.remove"
                @input="row.values[j]=($event.target as HTMLTextAreaElement).value" />
              <button class="toolbar-btn" :disabled="row.remove" @click="row.values[j]=value===null?'':null">NULL</button>
              <button v-if="!row.original" class="toolbar-btn" @click="row.values[j]=undefined">DEFAULT</button>
            </td>
          </template>
          <template v-else><td>—</td><td v-for="(cell,j) in row.values" :key="j">{{ cell ?? "NULL" }}</td></template>
        </tr>
      </tbody>
    </table>
  </div>
  <SqlChange v-if="review" :title="title" :sql="sql" :disabled="disabled || !sql" :confirm="deletion ? draft.data.object.name : undefined"
    @close="review=false" @submit="(s,run)=>{ review=false; emit('apply',s,run); }" />
</template>

<style scoped>
.grid-tools { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:6px; }
.edit-grid { overflow:auto; flex:1; min-height:0; }
th { position:sticky; top:0; background:var(--bg-tertiary); }
td { white-space:nowrap; padding:2px; }
td .sql-field { width:13em; min-height:1.75em; vertical-align:middle; resize:vertical; }
.changed { background:var(--bg-active); }
.removed { opacity:.55; }
</style>
