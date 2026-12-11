<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";

defineProps<{ title: string; busy?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { i18n } = useI18n();
const { dragStyle, onDragStart } = useDraggable();
const dialog = ref<HTMLDialogElement | null>(null);

onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
  <dialog
    ref="dialog"
    class="modal-dialog notice-dialog"
    aria-labelledby="notice-title"
    :style="dragStyle"
    @cancel.prevent="!busy && emit('close')"
  >
    <div class="dialog-header" @mousedown="onDragStart">
      <h3 id="notice-title">{{ title }}</h3>
      <button class="close-btn" autofocus :aria-label="i18n.dialog.confirm.cancel" :disabled="busy" @click="emit('close')">✕</button>
    </div>
    <div v-if="$slots.default" class="dialog-body"><slot /></div>
    <div v-if="$slots.actions" class="dialog-footer"><slot name="actions" /></div>
  </dialog>
</template>

<style scoped>
.notice-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  padding: 0;
  height: fit-content;
  width: min(620px, calc(100vw - 32px));
  color: var(--text-primary);
}
.notice-dialog:not([open]) {
  display: none;
}
.notice-dialog::backdrop {
  background: rgba(0, 0, 0, 0.55);
}
.notice-dialog .dialog-footer {
  flex-wrap: wrap;
}
</style>
