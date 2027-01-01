<script setup lang="ts">
import { onMounted,ref } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useDraggable } from "@/composables/useDraggable";
defineProps<{ title:string; busy?:boolean }>();
defineEmits<{ close:[]; cancel:[] }>();
const { i18n }=useI18n();
const {dragStyle,onDragStart}=useDraggable();
const element=ref<HTMLElement>();
onMounted(()=>element.value?.focus());
</script>

<template>
  <Teleport to="body">
    <div class="modal-overlay" @keydown.stop @keydown.esc.prevent="busy ? $emit('cancel') : $emit('close')">
      <section ref="element" class="modal-dialog sql-tool-dialog" tabindex="-1" role="dialog" aria-modal="true" :aria-label="title"
        :style="dragStyle">
        <div class="dialog-header" @mousedown="onDragStart">
          <h3>{{ title }}</h3>
          <button v-if="busy" class="toolbar-btn" @click="$emit('cancel')">{{ i18n.sql.cancel }}</button>
          <button v-else class="close-btn" :aria-label="i18n.toast.close" @click="$emit('close')">×</button>
        </div>
        <div class="dialog-body"><slot /></div>
        <div v-if="$slots.footer" class="dialog-footer"><slot name="footer" /></div>
      </section>
    </div>
  </Teleport>
</template>

<style>
.sql-tool-dialog { width:min(1060px,96vw); max-height:90vh; min-height:20em; display:flex; flex-direction:column; }
.sql-tool-dialog .dialog-body { overflow:auto; min-height:0; flex:1; display:flex; flex-direction:column; gap:9px; }
.sql-tool-dialog .dialog-footer { flex-wrap:wrap; }
.sql-tool-fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:8px; align-items:end; }
.sql-tool-fields label, .sql-tool-label { display:flex; flex-direction:column; gap:4px; min-width:0; color:var(--text-secondary); }
.sql-tool-fields input, .sql-tool-fields select, .sql-tool-label textarea { min-width:0; width:100%; }
.sql-tool-fields input[type=checkbox] { width:auto; }
.sql-tool-actions { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.sql-tool-code { max-height:26vh; overflow:auto; padding:8px; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; background:var(--bg-primary); border:1px solid var(--border-subtle); }
.sql-tool-table { border-collapse:collapse; width:100%; }
.sql-tool-table td,.sql-tool-table th { padding:5px 8px; border-bottom:1px solid var(--border-subtle); text-align:left; overflow-wrap:anywhere; }
</style>
