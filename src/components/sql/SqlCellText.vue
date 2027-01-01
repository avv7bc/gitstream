<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ column: string; value: string | null }>();
const colors = new Map([
  ["debug", "purple"], ["trace", "purple"], ["info", "accent"],
  ["warn", "orange"], ["warning", "orange"], ["error", "red"], ["fatal", "red"],
]);
const level = computed(() => {
  if (props.value === null || props.value.length > 10 || !/^(?:level|type|severity|log_level)$/i.test(props.column)) return;
  return colors.get(props.value.toLowerCase());
});
</script>

<template>
  <span v-if="level" class="level" :style="{ '--level-color': 'var(--' + level + ')' }">{{ value }}</span>
  <template v-else>{{ value ?? 'NULL' }}</template>
</template>

<style scoped>
.level {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 4px;
  border-radius: 3px;
  color: var(--level-color);
  background: color-mix(in srgb, var(--level-color) 13%, transparent);
}
.level::before { content: ""; width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
</style>
