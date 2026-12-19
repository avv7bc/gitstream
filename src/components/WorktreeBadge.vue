<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";
import type { BranchWorktree } from "@/types";

const props = defineProps<{ worktree?: BranchWorktree | null }>();
const { i18n } = useI18n();
const status = computed(() => {
  const t = i18n.value.branches;
  if (props.worktree?.dirty === true) return t.worktreeDirty;
  if (props.worktree?.dirty === false) return t.worktreeStatusClean;
  return t.worktreeUnknown;
});
</script>

<template>
  <span
    v-if="worktree"
    v-tooltip="`${status}\n${worktree.path}`"
    class="worktree-badge"
    :class="{ dirty: worktree.dirty === true, unknown: worktree.dirty === null }"
    role="img"
    :aria-label="`${status} — ${worktree.path}`"
  >
    <!-- SourceGit's Worktree icon (MIT), see docs/licenses/SourceGit-MIT.txt. -->
    <svg viewBox="0 0 1024 1024" aria-hidden="true" fill="currentColor">
      <path d="M853 267H514c-4 0-6-2-9-4l-38-66c-13-21-38-36-64-36H171c-41 0-75 34-75 75v555c0 41 34 75 75 75h683c41 0 75-34 75-75V341c0-41-34-75-75-75zm-683-43h233c4 0 6 2 9 4l38 66c13 21 38 36 64 36H853c6 0 11 4 11 11v75h-704V235c0-6 4-11 11-11zm683 576H171c-6 0-11-4-11-11V480h704V789c0 6-4 11-11 11z" />
    </svg>
  </span>
</template>

<style scoped>
.worktree-badge {
  display: inline-flex;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  color: var(--text-secondary);
}
.worktree-badge svg {
  width: 100%;
  height: 100%;
}
.worktree-badge.dirty { color: var(--yellow); }
.worktree-badge.unknown { color: var(--text-muted); }
</style>
