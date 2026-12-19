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
  >{{ worktree.dirty === null ? "▧" : worktree.dirty ? "▣" : "□" }}</span>
</template>

<style scoped>
.worktree-badge {
  flex: none;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1;
}
.worktree-badge.dirty { color: var(--yellow); }
.worktree-badge.unknown { opacity: 0.65; }
</style>
