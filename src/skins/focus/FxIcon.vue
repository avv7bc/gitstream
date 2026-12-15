<script setup lang="ts">
// Иконка скина Focus по имени (см. icons.ts).
import { ICONS, type FxIconName } from "./icons";


defineProps<{ name: FxIconName; size?: number }>();
</script>

<template>
  <svg
    class="fx-ic"
    :width="size ?? 16"
    :height="size ?? 16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    v-html="ICONS[name]"
  />
</template>

<style scoped>
.fx-ic {
  flex: none;
  display: block;
}
</style>
