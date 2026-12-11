<script setup lang="ts">
import { computed } from "vue";
import { usePullNotice } from "@/composables/usePull";
import { useConflicts } from "@/composables/useConflicts";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import { useRepo } from "@/composables/useRepo";

const emit = defineEmits<{ changed: [] }>();
const { notice, isRestoring, restore, dismiss } = usePullNotice();
const { repoState } = useConflicts();
const { files } = useFiles();
const { i18n } = useI18n();
const { repoInfo } = useRepo();
const canRestore = computed(() =>
  !!notice.value?.stash_oid
  && notice.value.status === "stash_pending"
  && repoState.value === "clean"
  && notice.value.branch === repoInfo.value?.current_branch
  && files.value.every(file => file.state === "untracked"),
);

async function restoreChanges() {
  await restore();
  emit("changed");
}
</script>

<template>
  <div v-if="notice" class="pull-notice" :class="notice.status" role="status">
    <div class="notice-text">
      <strong>{{ i18n.pullNotice[notice.status] }}</strong>
      <span v-if="notice.stash_oid">{{ i18n.pullNotice.backup }} <code>{{ notice.stash_oid.slice(0, 12) }}</code></span>
      <span v-if="['blocked', 'stash_pending', 'restore_failed', 'retry_failed'].includes(notice.status) && notice.details">{{ notice.details }}</span>
    </div>
    <button v-if="canRestore" class="btn btn-secondary" :disabled="isRestoring" @click="restoreChanges">
      {{ i18n.pullNotice.restore }}
    </button>
    <button class="dismiss" :aria-label="i18n.pullNotice.dismiss" @click="dismiss">✕</button>
  </div>
</template>

<style scoped>
.pull-notice {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-subtle);
  border-left: 3px solid var(--yellow);
  background: var(--bg-tertiary);
  font-size: var(--font-size-sm);
  flex-shrink: 0;
}
.pull-notice.complete,
.pull-notice.restored {
  border-left-color: var(--green);
}
.notice-text {
  min-width: 0;
  display: grid;
  gap: 2px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.notice-text span {
  color: var(--text-muted);
}
.dismiss {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
</style>
