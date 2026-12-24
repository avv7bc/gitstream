<script setup lang="ts">
import { ref, onMounted } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import DialogSubtitle from "./DialogSubtitle.vue";

const props = defineProps<{
  message: string;
  title?: string;
  focusCancel?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  checkboxLabel?: string;
  items?: string[];
  confirmDisabled?: boolean;
  /** Подзаголовок шапки (объект операции); по умолчанию — «репозиторий · ветка». */
  subtitle?: string;
  /** Показывать subtitle моноширинным (имя ветки/тега). */
  subtitleMono?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [checkboxChecked: boolean];
}>();

const checked = ref(false);
const dialogRef = ref<HTMLElement | null>(null);
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

// Забираем фокус с элемента под диалогом: иначе Enter активирует его
// (или кнопку подтверждения) — для quit-диалога это закрывало программу.
onMounted(() => {
  if (props.focusCancel) dialogRef.value?.querySelector<HTMLButtonElement>(".dialog-footer .btn-secondary")?.focus();
  else dialogRef.value?.focus();
});

// Enter = подтвердить (как в PullDialog). Если фокус на конкретной кнопке
// (Tab-навигация) — активируется она, иначе срабатывает кнопка подтверждения.
function onEnterKey(e: KeyboardEvent) {
  if (props.focusCancel || (e.target as HTMLElement)?.tagName === "BUTTON") return;
  e.preventDefault();
  onConfirm();
}

function onConfirm() {
  if (props.confirmDisabled) return;
  emit("confirm", props.checkboxLabel ? checked.value : false);
}
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal-dialog confirm-dialog" :style="dragStyle" tabindex="-1" ref="dialogRef" @keydown.enter="onEnterKey">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ title ?? i18n.dialog.confirm.title }}</h3>
        <DialogSubtitle :text="subtitle || null" :mono="subtitleMono" />
        <button class="close-btn" v-tooltip="i18n.toast.close + ' (Esc)'" :aria-label="i18n.toast.close" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <p class="confirm-message">{{ message }}</p>
        <slot />
        <ul v-if="items && items.length" class="confirm-list">
          <li v-for="item in items" :key="item">{{ item }}</li>
        </ul>
        <label v-if="checkboxLabel" class="confirm-checkbox">
          <input type="checkbox" v-model="checked" />
          {{ checkboxLabel }}
        </label>
      </div>

      <div class="dialog-footer">
        <button v-if="cancelLabel !== ''" class="btn btn-secondary" v-tooltip="(cancelLabel ?? i18n.dialog.confirm.cancel) + ' (Esc)'" @click="$emit('close')">
          {{ cancelLabel ?? i18n.dialog.confirm.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd>
        </button>
        <button
          class="btn"
          :class="danger ? 'btn-danger' : 'btn-primary'"
          :disabled="confirmDisabled"
          v-tooltip="(confirmLabel || i18n.dialog.confirm.ok) + (focusCancel ? '' : ' (Enter)')"
          @click="onConfirm"
        >
          {{ confirmLabel || i18n.dialog.confirm.ok }}<kbd v-if="!focusCancel" class="btn-kbd" aria-hidden="true">↵</kbd>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm-dialog {
  width: 360px;
}

.confirm-message {
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  line-height: 1.5;
}

.confirm-checkbox {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
}

.confirm-list {
  margin: 8px 0 0;
  padding: 6px 8px;
  max-height: 160px;
  overflow-y: auto;
  list-style: none;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
}
.confirm-list li {
  padding: 1px 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
