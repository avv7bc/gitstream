<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useDraggable } from "@/composables/useDraggable";
import { showSqlToast } from "@/composables/useToast";

const props = defineProps<{ title: string; sql: string; confirm?: string; confirmLabel?: string; disabled?: boolean }>();
const emit = defineEmits<{ close: []; submit: [sql: string, execute: boolean] }>();
const { i18n } = useI18n();
const { dragStyle, onDragStart } = useDraggable();
const confirmation = ref("");
const blocked = computed(() => props.disabled || (!!props.confirm && confirmation.value !== props.confirm));
const dialog = ref<HTMLElement>();
watch(() => props.sql, () => { confirmation.value = ""; });
onMounted(() => dialog.value?.focus());
function submit(execute: boolean) {
  if (blocked.value) return;
  if (!props.sql) {
    showSqlToast({ kind: "warning", title: i18n.value.studio.invalid });
    return;
  }
  emit("submit", props.sql, execute);
}
</script>

<template>
  <Teleport to="body">
    <div class="modal-overlay" @keydown.stop @keydown.esc.prevent="emit('close')">
      <section ref="dialog" tabindex="-1" class="modal-dialog sql-change" role="dialog" aria-modal="true"
        :aria-label="title" :style="dragStyle">
        <div class="dialog-header" @mousedown="onDragStart">
          <h3>{{ title }}</h3>
          <button class="close-btn" :aria-label="i18n.toast.close" @click="emit('close')">×</button>
        </div>
        <div class="dialog-body">
          <slot />
          <div class="sql-script">
            <span class="form-label">{{ i18n.studio.sqlPreview }}</span>
            <pre tabindex="0">{{ sql }}</pre>
          </div>
          <label v-if="confirm">{{ i18n.studio.confirm.replace("{name}", confirm) }}
            <input v-model="confirmation" class="form-input" autocomplete="off" />
          </label>
        </div>
        <div class="dialog-footer">
          <button class="btn btn-secondary" @click="emit('close')">{{ i18n.mail.cancel }}</button>
          <button v-if="!confirmLabel" class="btn btn-secondary" :disabled="blocked" @click="submit(false)">{{ i18n.studio.openSql }}</button>
          <button class="btn" :class="confirm ? 'btn-danger' : 'btn-primary'" :disabled="blocked" @click="submit(true)">
            {{ confirmLabel ?? i18n.studio.apply }}
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.sql-change { width: min(760px, 94vw); max-height: 90vh; font-size: var(--font-size-sm); color: var(--text-primary); }
.dialog-header h3 { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dialog-body { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
.dialog-body :deep(label) { display: grid; gap: 4px; min-width: 0; align-content: start; color: var(--text-secondary); overflow-wrap: anywhere; }
.dialog-body :deep(.check) { display: flex; align-items: center; gap: 6px; align-self: center; }
.dialog-body :deep(:is(.form-input, .form-select)) { min-width: 0; height: 30px; padding: 3px 8px; font-size: inherit; }
.dialog-body :deep(.form-select) { padding-right: 28px; }
.dialog-body :deep(textarea.form-input) { height: 7em; resize: vertical; font-family: var(--font-mono); padding: 8px; }
.dialog-body :deep(.fields) { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; align-items: end; }
.sql-script pre { min-height: 3.5em; max-height: 25vh; overflow: auto; padding: 10px; background: var(--bg-primary); border: 1px solid var(--border-subtle); border-radius: var(--radius); font-family: var(--font-mono); user-select: text; white-space: pre-wrap; overflow-wrap: anywhere; }
.dialog-footer { flex-wrap: wrap; }
.dialog-footer button:first-child { margin-right: auto; }
</style>
