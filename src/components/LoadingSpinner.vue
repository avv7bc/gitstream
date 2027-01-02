<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <span class="mail-spin loading-spinner" role="status" :aria-label="label" :title="label" />
</template>

<style scoped>
.loading-spinner { display: inline-block; vertical-align: middle; }
</style>
