<script setup lang="ts">
import { ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useRepo } from "@/composables/useRepo";
import { useI18n } from "@/composables/useI18n";

const props = defineProps<{
  reference: string;
  mode: "merge" | "rebase" | "ff-only";
}>();

const emit = defineEmits<{ pending: [pending: boolean] }>();
const { repoPath } = useRepo();
const { i18n } = useI18n();
const paths = ref<string[]>([]);
const pending = ref(false);
const error = ref("");

watch([repoPath, () => props.reference, () => props.mode], async ([path, reference, mode], _, onCleanup) => {
  paths.value = [];
  error.value = "";
  const shouldCheck = Boolean(path && reference && mode !== "ff-only");
  pending.value = shouldCheck;
  emit("pending", shouldCheck);
  if (!path || !shouldCheck) return;

  let current = true;
  onCleanup(() => { current = false; });
  try {
    const result = await invoke<string[]>("get_conflict_preview", { repoPath: path, reference });
    if (current) paths.value = result;
  } catch (reason) {
    if (current) error.value = String(reason);
  } finally {
    if (current) {
      pending.value = false;
      emit("pending", false);
    }
  }
}, { immediate: true });
</script>

<template>
  <div v-if="reference && mode !== 'ff-only'" class="conflict-preview" aria-live="polite">
    <strong v-if="pending">{{ i18n.conflict.previewLoading }}</strong>
    <strong v-else-if="error" :title="error">{{ i18n.conflict.previewUnavailable }}</strong>
    <template v-else-if="paths.length">
      <strong class="conflict-warning">{{ i18n.conflict.previewWarning }}</strong>
      <ul class="conflict-paths">
        <li v-for="path in paths" :key="path" :title="path">{{ path }}</li>
      </ul>
    </template>
    <strong v-else>{{ i18n.conflict.previewClean }}</strong>
    <p v-if="!pending && !error">
      {{ reference.startsWith("refs/remotes/") ? i18n.conflict.previewRemote : i18n.conflict.previewLocal }}
      <template v-if="mode === 'rebase'">{{ i18n.conflict.previewRebase }}</template>
    </p>
  </div>
</template>

<style scoped>
.conflict-preview {
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  padding-block: 8px;
}
.conflict-preview p { margin: 4px 0 0; color: var(--text-muted); }
.conflict-warning { color: var(--yellow); }
.conflict-paths {
  max-height: 100px;
  overflow: auto;
  list-style: none;
  padding: 4px 8px;
  margin: 4px 0 0;
  background: var(--bg-tertiary);
  border-radius: var(--radius);
  font-family: var(--font-mono);
}
.conflict-paths li { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
</style>
