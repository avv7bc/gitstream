<script setup lang="ts">
import { computed } from "vue";
import ToastCard from "./ToastCard.vue";
import { usePullNotice } from "@/composables/usePull";
import { useConflicts } from "@/composables/useConflicts";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import { useRepo } from "@/composables/useRepo";
import type { ToastKind } from "@/composables/useToast";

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

const kind = computed<ToastKind>(() => {
  switch (notice.value?.status) {
    case "complete":
    case "restored":
      return "success";
    case "stash_pending":
    case "backup_kept":
      return "warning";
    default:
      return "error";
  }
});

// Успешный Pull — короткое уведомление, скрывается само; проблемы висят до закрытия.
const timeout = computed(() => kind.value === "success" ? 5000 : 0);

async function restoreChanges() {
  await restore();
  emit("changed");
}
</script>

<template>
  <ToastCard
    v-if="notice"
    :title="i18n.pullNotice[notice.status]"
    :kind="kind"
    :timeout="timeout"
    :busy="isRestoring"
    :close-label="i18n.pullNotice.dismiss"
    @close="dismiss"
  >
    <template v-if="notice.stash_oid || details">
      <p v-if="notice.stash_oid">{{ i18n.pullNotice.backup }} <code>{{ notice.stash_oid.slice(0, 12) }}</code></p>
      <p v-if="details">{{ details }}</p>
    </template>
    <template v-if="canRestore" #actions>
      <button class="toast-btn" :disabled="isRestoring" @click="restoreChanges">
        {{ i18n.pullNotice.restore }}
      </button>
    </template>
  </ToastCard>
</template>
