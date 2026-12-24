<script setup lang="ts">
import type { TreeNode } from "@/utils/sourceTree";
import MailIcon from "./mail/MailIcon.vue";

const icons = { repo: "repo", folder: "custom", mail: "mail", clone: "fetch", settings: "settings" } as const;
defineProps<{ type: TreeNode["type"] | "clone" | "settings" }>();
</script>

<template>
  <MailIcon :name="icons[type]" class="source-icon" :class="'source-icon--' + type" />
</template>

<style scoped>
.source-icon {
  --git-color: color-mix(in srgb, #ff4526 53%, var(--text-primary));
  --mail-color: var(--blue);
  --folder-color: var(--yellow);
  flex-shrink: 0;
  stroke-width: 2;
}
/* В светлых темах боковая панель остаётся тёмной, а меню открываются на светлом фоне. */
@supports (color: light-dark(black, white)) {
  .source-icon {
    --git-color: light-dark(#c53b28, #ff9982);
    --mail-color: light-dark(#2264c5, var(--blue));
    --folder-color: light-dark(#996600, var(--yellow));
  }
}
.source-icon--repo,
.source-icon--clone { stroke: var(--git-color); }
.source-icon--settings { stroke: var(--mail-color); }
.source-icon--mail {
  stroke: var(--mail-color);
  fill: color-mix(in srgb, var(--mail-color) 24%, transparent);
}
.source-icon--folder {
  stroke: var(--folder-color);
  fill: color-mix(in srgb, var(--folder-color) 24%, transparent);
}
</style>
