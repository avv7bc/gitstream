<script setup lang="ts">
import type { TreeNode } from "@/utils/sourceTree";
import MailIcon from "./mail/MailIcon.vue";

const icons = { folder: "custom", mail: "mail", clone: "fetch", settings: "settings" } as const;
defineProps<{ type: TreeNode["type"] | "clone" | "settings" }>();
</script>

<template>
  <!-- Git logo by Jason Long, CC BY 3.0. Цвет адаптирован под тему, см. README.md. -->
  <svg v-if="type === 'repo'" class="source-icon source-icon--repo" width="14" height="14" viewBox="0 0 78 78" aria-hidden="true">
    <path transform="translate(10 10) rotate(-45 29 29)" d="M5,58c-2.76142,0 -5,-2.23858 -5,-5v-48c0,-2.76142 2.23858,-5 5,-5h33v12.54404c-2.06553,0.94801 -3.5,3.03446 -3.5,5.45596c0,0.73514 0.13221,1.43941 0.37415,2.09031l-15.28384,15.28384c-0.6509,-0.24194 -1.35517,-0.37415 -2.09031,-0.37415c-3.31371,0 -6,2.68629 -6,6c0,3.31371 2.68629,6 6,6c3.31371,0 6,-2.68629 6,-6c0,-0.73514 -0.13221,-1.43941 -0.37415,-2.09031l14.87415,-14.87415l0,11.50851c-2.06553,0.94801 -3.5,3.03446 -3.5,5.45596c0,3.31371 2.68629,6 6,6c3.31371,0 6,-2.68629 6,-6c0,-2.42149 -1.43447,-4.50795 -3.5,-5.45596l0,-12.08808c2.06553,-0.94801 3.5,-3.03446 3.5,-5.45596c0,-2.42149 -1.43447,-4.50795 -3.5,-5.45596l0,-12.54404h10c2.76142,0 5,2.23858 5,5v48c0,2.76142 -2.23858,5 -5,5z" />
  </svg>
  <MailIcon v-else :name="icons[type]" class="source-icon" :class="'source-icon--' + type" />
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
.source-icon--repo { fill: var(--git-color); }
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
