<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import DialogSubtitle from "./DialogSubtitle.vue";
import DialogFooterCmd from "./DialogFooterCmd.vue";
import { gitCmd } from "./dialogParts";

const emit = defineEmits<{
  close: [];
  confirm: [payload: { message: string | null; includeUntracked: boolean }];
}>();

const message = ref("");
const includeUntracked = ref(true);
const inputRef = ref<HTMLInputElement | null>(null);
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

// Превью команды (опциональный хук скина) — как stash_save в mutation.rs.
const footerCmd = computed(() => {
  const msg = message.value.trim();
  return gitCmd("stash", "push", includeUntracked.value && "--include-untracked", msg && "-m", msg);
});

function submit() {
  emit("confirm", {
    message: message.value.trim() ? message.value.trim() : null,
    includeUntracked: includeUntracked.value,
  });
}

onMounted(() => {
  inputRef.value?.focus();
});
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')" @keydown.escape="$emit('close')" tabindex="-1">
    <div class="modal-dialog stash-dialog" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.dialog.stashSave.title }}</h3>
        <DialogSubtitle />
        <button class="close-btn" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <div class="form-group">
          <label class="form-label" for="stash-msg">{{ i18n.dialog.stashSave.msgLabel }}</label>
          <input
            id="stash-msg"
            ref="inputRef"
            v-model="message"
            class="form-input"
            type="text"
            placeholder="WIP: ..."
            @keydown.enter="submit"
            @keydown.escape="$emit('close')"
          />
        </div>

        <label class="stash-opt">
          <input type="checkbox" v-model="includeUntracked" />
          {{ i18n.dialog.stashSave.includeUntracked }}
        </label>
      </div>

      <div class="dialog-footer">
        <DialogFooterCmd :cmd="footerCmd" />
        <button class="btn btn-secondary" @click="$emit('close')">{{ i18n.dialog.stashSave.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd></button>
        <button class="btn btn-primary" @click="submit">{{ i18n.dialog.stashSave.stash }}<kbd class="btn-kbd" aria-hidden="true">↵</kbd></button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stash-dialog {
  width: 420px;
}
.stash-opt {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  margin-top: 4px;
}
</style>
