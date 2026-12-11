<script setup lang="ts">
import { computed } from "vue";
import NoticeDialog from "./NoticeDialog.vue";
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

const details = computed(() => {
  const outcome = notice.value;
  if (!outcome || !["blocked", "stash_pending", "restore_failed", "retry_failed"].includes(outcome.status)) return "";
  return outcome.details;
});

async function restoreChanges() {
  await restore();
  emit("changed");
}
</script>

<template>
  <NoticeDialog v-if="notice" :title="i18n.pullNotice[notice.status]" :busy="isRestoring" @close="dismiss">
    <div v-if="notice.stash_oid || details" class="notice-text">
      <p v-if="notice.stash_oid">{{ i18n.pullNotice.backup }} <code>{{ notice.stash_oid.slice(0, 12) }}</code></p>
      <p v-if="details">{{ details }}</p>
    </div>
    <template #actions>
      <button v-if="canRestore" class="btn btn-primary" :disabled="isRestoring" @click="restoreChanges">
        {{ i18n.pullNotice.restore }}
      </button>
      <button class="btn btn-secondary" :disabled="isRestoring" @click="dismiss">{{ i18n.pullNotice.dismiss }}</button>
    </template>
  </NoticeDialog>
</template>

<style scoped>
.notice-text {
  display: grid;
  gap: 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
}
</style>
