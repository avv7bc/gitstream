<script setup lang="ts">
import { ref, watch } from "vue";
import MailIcon from "@/components/mail/MailIcon.vue";
import { useI18n } from "@/composables/useI18n";
import { showSqlToast } from "@/composables/useToast";
import type { SqlRows } from "@/composables/useSqlSources";

const props = defineProps<{
  column: SqlRows["columns"][number];
  row: number;
  value: string | null;
}>();
defineEmits<{ close: [] }>();
const { i18n } = useI18n();
const wrap = ref(true);
const width = ref(30);
const content = ref<HTMLPreElement>();
watch(() => [props.row, props.column, props.value], () => content.value?.scrollTo(0, 0));

function resize(percent: number) {
  width.value = Math.max(20, Math.min(70, Math.round(percent)));
}

function drag(event: PointerEvent) {
  const grip = event.currentTarget as HTMLElement;
  if (!grip.hasPointerCapture(event.pointerId)) return;
  const bounds = grip.parentElement!.getBoundingClientRect();
  resize(100 * (bounds.right - event.clientX) / bounds.width);
}

async function copyValue() {
  try {
    await navigator.clipboard.writeText(props.value ?? "NULL");
    showSqlToast({ title: i18n.value.sql.valueCopied, kind: "success", timeout: 1800 });
  } catch {
    showSqlToast({ title: i18n.value.sql.copyFailed, kind: "error" });
  }
}
</script>

<template>
  <div class="value-grip" role="separator" aria-orientation="vertical" tabindex="0"
    :aria-label="i18n.sql.resize" :aria-valuenow="width" aria-valuemin="20" aria-valuemax="70"
    @pointerdown.prevent="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)"
    @pointermove="drag" @dblclick="width = 30"
    @keydown.left.prevent="resize(width + 5)" @keydown.right.prevent="resize(width - 5)" />
  <aside class="value-panel" :style="{ width: width + '%' }" :aria-label="i18n.studio.value">
    <header>
      <span class="row-number">#{{ row }}</span>
      <strong :title="column.name">{{ column.name }}</strong>
      <span v-if="column.dataType" class="data-type" :title="column.dataType">{{ column.dataType }}</span>
      <button :title="i18n.sql.wrapValue" :aria-label="i18n.sql.wrapValue" :aria-pressed="wrap" @click="wrap = !wrap">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18M3 11h14a4 4 0 0 1 0 8h-6m3-3-3 3 3 3M3 19h3"/></svg>
      </button>
      <button :title="i18n.sql.copyValue" :aria-label="i18n.sql.copyValue" @click="copyValue">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg>
      </button>
      <button :title="i18n.toast.close" :aria-label="i18n.toast.close" @click="$emit('close')"><MailIcon name="x" :size="15" /></button>
    </header>
    <pre ref="content" tabindex="0" :class="{ wrap, special: value === null || value === '' }">{{ value === '' ? i18n.sql.emptyString : value ?? "NULL" }}</pre>
  </aside>
</template>

<style scoped>
.value-grip { flex: 0 0 5px; background: linear-gradient(to right, transparent 2px, var(--border) 2px 3px, transparent 3px); cursor: col-resize; touch-action: none; }
.value-grip:hover, .value-grip:active, .value-grip:focus-visible { background: var(--accent); }
.value-panel { display: flex; flex-direction: column; min-width: min(215px, 55%); flex: none; background: var(--bg-primary); color: var(--text-primary); }
header { display: flex; align-items: center; gap: 4px; padding: 2px 4px 2px 8px; background: var(--bg-tertiary); border-bottom: 1px solid var(--border-subtle); }
.row-number, .data-type { color: var(--text-secondary); font-size: var(--font-size-xs); }
strong, .data-type { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
strong { font-size: var(--font-size-sm); }
.data-type { max-width: 32%; }
button { display: grid; place-items: center; flex: 0 0 24px; height: 23px; color: var(--text-secondary); border-radius: 3px; }
button:first-of-type { margin-left: auto; }
button:hover { background: var(--bg-hover); color: var(--text-primary); }
button[aria-pressed="true"] { background: var(--bg-active); color: var(--accent); }
svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linejoin: round; stroke-linecap: round; }
pre { flex: 1; margin: 0; padding: 8px 10px; overflow: auto; user-select: text; white-space: pre; tab-size: 4; font: var(--font-size-sm)/1.45 var(--font-mono); }
pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
pre.special { color: var(--text-secondary); font-style: italic; }
</style>
