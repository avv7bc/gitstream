<script setup lang="ts">
import { useI18n } from "@/composables/useI18n";

const { i18n } = useI18n();
</script>

<template>
  <button class="toolbar-btn icon-only" v-tooltip="i18n.settings.title + ' (Alt+P)'" :aria-label="i18n.settings.title">
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
      <line x1="2" y1="4" x2="7.5" y2="4"/>
      <line x1="12.5" y1="4" x2="14" y2="4"/>
      <circle cx="10" cy="4" r="2.5" fill="currentColor" stroke="none"/>
      <line x1="2" y1="8" x2="3.5" y2="8"/>
      <line x1="8.5" y1="8" x2="14" y2="8"/>
      <circle cx="6" cy="8" r="2.5" fill="currentColor" stroke="none"/>
      <line x1="2" y1="12" x2="7.5" y2="12"/>
      <line x1="12.5" y1="12" x2="14" y2="12"/>
      <circle cx="10" cy="12" r="2.5" fill="currentColor" stroke="none"/>
    </svg>
  </button>
</template>
