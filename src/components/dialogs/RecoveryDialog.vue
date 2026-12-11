<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { invoke } from "@/composables/useProgress";

type RecoveryEntry = {
  id: string;
  kind: "amend" | "rebase" | "delete_branch";
  branch: string;
  previous: string;
  current: string | null;
};

const props = defineProps<{ repoPath: string }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const { i18n } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const { dragStyle, onDragStart } = useDraggable();
const entries = ref<RecoveryEntry[]>([]);
const busy = ref(true);
const error = ref("");

async function refresh() {
  entries.value = await invoke<RecoveryEntry[]>("get_recovery_entries", { repoPath: props.repoPath });
}

async function undo(entry: RecoveryEntry) {
  busy.value = true;
  error.value = "";
  try {
    await invoke("do_undo_operation", {
      repoPath: props.repoPath,
      id: entry.id,
      previous: entry.previous,
      current: entry.current,
    });
    emit("changed");
    await refresh();
  } catch (failure) {
    error.value = String(failure);
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  dialog.value?.focus();
  try {
    await refresh();
  } catch (failure) {
    error.value = String(failure);
  } finally {
    busy.value = false;
  }
});
</script>

<template>
  <div class="modal-overlay" @click.self="!busy && $emit('close')">
    <div ref="dialog" class="modal-dialog recovery-dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="recovery-title" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3 id="recovery-title">{{ i18n.recovery.title }}</h3>
        <button class="close-btn" :disabled="busy" :aria-label="i18n.dialog.confirm.cancel" @click="$emit('close')">×</button>
      </div>
      <div class="dialog-body">
        <p v-if="error" class="recovery-error" role="alert">{{ error }}</p>
        <p v-else-if="!busy && entries.length === 0">{{ i18n.recovery.empty }}</p>
        <ul v-if="entries.length" class="recovery-list">
          <li v-for="entry in entries" :key="entry.id">
            <div class="recovery-summary">
              <strong>{{ entry.branch }}</strong>
              <code>{{ entry.current ? `${entry.current.slice(0, 8)} → ` : "" }}{{ entry.previous.slice(0, 8) }}</code>
            </div>
            <button type="button" class="btn btn-secondary" :disabled="busy" @click="undo(entry)">{{ i18n.recovery[entry.kind] }}</button>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.recovery-dialog {
  width: min(580px, calc(100vw - 32px));
}
.recovery-list {
  list-style: none;
  padding: 0;
  margin: 0;
  overflow: auto;
  max-height: 55vh;
}
.recovery-list li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
}
.recovery-list li + li {
  border-top: 1px solid var(--border);
}
.recovery-summary {
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
}
.recovery-summary code {
  color: var(--text-muted);
}
.recovery-error {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
