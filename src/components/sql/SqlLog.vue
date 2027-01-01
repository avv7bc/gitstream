<script setup lang="ts">
import { useI18n } from "@/composables/useI18n";
import type { SqlLogEntry } from "@/composables/useSqlLog";
import MailIcon from "@/components/mail/MailIcon.vue";

defineProps<{ entries: SqlLogEntry[] }>();
const { i18n } = useI18n();
const icons = { success: "check", error: "x", warning: "alert", info: "history" } as const;
</script>

<template>
  <ol v-if="entries.length" class="sql-log" :aria-label="i18n.sql.log" tabindex="0">
    <li v-for="entry in entries" :key="entry.id" :class="entry.kind">
      <time :title="new Date(entry.time).toLocaleString()">{{ new Date(entry.time).toTimeString().slice(0, 8) }}</time>
      <MailIcon :name="icons[entry.kind]" />
      <div>
        <span>{{ entry.title }}</span>
        <span v-if="entry.summary" class="summary">{{ entry.summary }}</span>
        <div v-if="entry.text" class="details">{{ entry.text }}</div>
      </div>
    </li>
  </ol>
  <p v-else class="empty">{{ i18n.sql.emptyLog }}</p>
</template>

<style scoped>
.sql-log {
  min-height: 0;
  overflow: auto;
  list-style: none;
  margin: 0;
  padding: 0;
  user-select: text;
  cursor: text;
}
li {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr);
  align-items: baseline;
  gap: 8px;
  padding: 5px 8px;
  line-height: 1.45;
  border-bottom: 1px solid var(--border-subtle);
  overflow-wrap: anywhere;
}
li:hover { background: var(--bg-hover); }
time, .summary, .details, .empty { color: var(--text-secondary); }
time, .details { font-family: var(--font-mono); font-size: var(--font-size-xs); }
.mi { align-self: start; margin-top: 0.18em; color: var(--accent); }
.success .mi { color: var(--green); }
.warning .mi { color: var(--yellow); }
.error .mi { color: var(--red); }
.summary { margin-inline-start: 10px; font-variant-numeric: tabular-nums; }
.details { white-space: pre-wrap; margin-top: 2px; }
.empty { padding: 7px 8px; }
</style>
