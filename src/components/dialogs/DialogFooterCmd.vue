<script setup lang="ts">
// Превью git-команды слева в футере диалога (только там, где команда
// однозначно выводится из состояния формы). Опциональный хук скинов:
// в dialogs.css скрыт, скин показывает его сам.
defineProps<{ cmd: string | null | undefined }>();
</script>

<template>
  <span v-if="cmd" class="footer-cmd" :title="cmd">
    <svg class="footer-cmd-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 4.5l3 3.5-3 3.5M7.5 12h5.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    <span class="footer-cmd-text">{{ cmd }}</span>
  </span>
</template>
