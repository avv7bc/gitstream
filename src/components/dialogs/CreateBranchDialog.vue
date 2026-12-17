<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import DialogSubtitle from "./DialogSubtitle.vue";
import DialogFooterCmd from "./DialogFooterCmd.vue";
import { gitCmd } from "./dialogParts";

const props = defineProps<{
  defaultStart: string | null;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [payload: { name: string; startPoint: string | null; checkout: boolean }];
}>();

const name = ref("");
const startPoint = ref(props.defaultStart ?? "");
const checkout = ref(true);
const inputRef = ref<HTMLInputElement | null>(null);
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

const INVALID = /[\s~^:?*[\\]/;
const canCreate = computed(() => {
  const t = name.value.trim();
  return t.length > 0 && !t.startsWith("-") && !INVALID.test(t);
});

// Превью команды (опциональный хук скина) — как create_branch в mutation.rs.
const footerCmd = computed(() => {
  if (!canCreate.value) return null;
  const start = startPoint.value.trim() || null;
  return checkout.value
    ? gitCmd("switch", "-c", name.value.trim(), start)
    : gitCmd("branch", name.value.trim(), start);
});

function submit() {
  if (!canCreate.value) return;
  emit("confirm", {
    name: name.value.trim(),
    startPoint: startPoint.value.trim() ? startPoint.value.trim() : null,
    checkout: checkout.value,
  });
}

onMounted(() => {
  inputRef.value?.focus();
});
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')" @keydown.escape="$emit('close')" tabindex="-1">
    <div class="modal-dialog create-branch-dialog" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.dialog.createBranch.title }}</h3>
        <DialogSubtitle />
        <button class="close-btn" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <div class="form-group">
          <label class="form-label" for="cb-name">{{ i18n.dialog.createBranch.nameLabel }}</label>
          <input
            id="cb-name"
            ref="inputRef"
            v-model="name"
            class="form-input"
            type="text"
            placeholder="feature/my-branch"
            @keydown.enter="submit"
            @keydown.escape="$emit('close')"
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="cb-start">{{ i18n.dialog.createBranch.startLabel }}</label>
          <input
            id="cb-start"
            v-model="startPoint"
            class="form-input"
            type="text"
            placeholder="HEAD"
            @keydown.enter="submit"
            @keydown.escape="$emit('close')"
          />
        </div>

        <label class="cb-opt">
          <input type="checkbox" v-model="checkout" />
          {{ i18n.dialog.createBranch.checkoutAfter }}
        </label>
      </div>

      <div class="dialog-footer">
        <DialogFooterCmd :cmd="footerCmd" />
        <button class="btn btn-secondary" @click="$emit('close')">{{ i18n.dialog.createBranch.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd></button>
        <button class="btn btn-primary" :disabled="!canCreate" @click="submit">
          {{ i18n.dialog.createBranch.create }}<kbd class="btn-kbd" aria-hidden="true">↵</kbd>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.create-branch-dialog {
  width: 420px;
}
.cb-opt {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  margin-top: 4px;
}
</style>
