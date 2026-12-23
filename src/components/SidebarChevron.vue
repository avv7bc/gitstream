<script setup lang="ts">
defineProps<{ expanded: boolean }>();
</script>

<template>
  <svg class="chevron" :class="{ expanded }" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" />
  </svg>
</template>
