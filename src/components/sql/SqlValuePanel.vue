<script setup lang="ts">
import { computed, ref, watch } from "vue";
import SqlCellText from "./SqlCellText.vue";
import MailIcon from "@/components/mail/MailIcon.vue";
import { useI18n } from "@/composables/useI18n";
import { showSqlToast } from "@/composables/useToast";
import type { SqlRows } from "@/composables/useSqlSources";

const props = defineProps<{
  columns: SqlRows["columns"];
  cells: SqlRows["rows"][number];
  activeColumn: number;
  row: number;
  rowCount: number;
  offset: number;
}>();
defineEmits<{ close: []; row: [row: number]; column: [column: number] }>();
const mode = defineModel<"record" | "value">("mode", { default: "record" });
const column = computed(() => props.columns[props.activeColumn]);
const value = computed(() => props.cells?.[props.activeColumn] ?? null);
const { i18n } = useI18n();
const wrap = ref(true);
const width = ref(30);
const pretty = ref(true);
const formatted = computed(() => {
  const raw = value.value?.trim();
  if (!raw || raw.length > 200_000 || !/^(\{|\[)/.test(raw)) return;
  try { JSON.parse(raw); } catch { return; }
  // Format the original tokens to keep large integers and repeated keys intact.
  let depth = 0;
  let previous = "";
  let output = "";
  const line = () => "\n" + "  ".repeat(depth);
  for (const token of raw.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) ?? []) {
    if (token === "}" || token === "]") {
      depth--;
      if (previous !== "{" && previous !== "[") output += line();
    } else if (previous === "{" || previous === "[" || previous === ",") output += line();
    output += token === ":" ? ": " : token;
    if ((token === "{" || token === "[") && ++depth > 64) return;
    previous = token;
  }
  return output;
});
const content = ref<HTMLPreElement>();
watch(() => [props.row, props.activeColumn, value.value], () => content.value?.scrollTo(0, 0));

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
    await navigator.clipboard.writeText(value.value ?? "NULL");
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
    <header class="view-tabs">
      <button v-for="tab in ['record', 'value'] as const" :key="tab" class="view-tab"
        :aria-pressed="mode === tab" @click="mode = tab">{{ i18n.resultView[tab] }}</button>
      <button class="view-close" :title="i18n.toast.close" :aria-label="i18n.toast.close" @click="$emit('close')"><MailIcon name="x" :size="15" /></button>
    </header>
    <template v-if="mode === 'record'">
      <header class="view-meta">
        <span>{{ offset ? '#' + (offset + row) + ' · ' : '' }}{{ i18n.resultView.row.replace('{n}', String(row)).replace('{total}', String(rowCount)) }}</span>
        <span class="space" />
        <button :disabled="row <= 1" :title="i18n.resultView.previous" :aria-label="i18n.resultView.previous" @click="$emit('row', row - 1)">
          <MailIcon name="down" class="up" :size="15" />
        </button>
        <button :disabled="row >= rowCount" :title="i18n.resultView.next" :aria-label="i18n.resultView.next" @click="$emit('row', row + 1)">
          <MailIcon name="down" :size="15" />
        </button>
      </header>
      <div class="record-fields">
        <button v-for="(field, index) in columns" :key="index" class="record-field" :class="{ active: index === activeColumn }"
          :title="field.name" @click="$emit('column', index); mode = 'value'">
          <span class="field-name">{{ field.name }}</span>
          <span class="field-value" :class="{ special: cells?.[index] == null || cells?.[index] === '' }"><SqlCellText :column="field.name" :value="cells?.[index] === '' ? i18n.sql.emptyString : cells?.[index] ?? null" /></span>
        </button>
      </div>
    </template>
    <template v-else>
      <header class="view-meta">
        <span class="row-number">#{{ offset + row }}</span>
        <strong :title="column.name">{{ column.name }}</strong>
        <span v-if="column.dataType" class="data-type" :title="column.dataType">{{ column.dataType }}</span>
        <span class="space" />
        <button v-if="formatted !== undefined" :title="i18n.resultView.pretty" :aria-label="i18n.resultView.pretty" :aria-pressed="pretty" @click="pretty = !pretty">{ }</button>
        <button :title="i18n.sql.wrapValue" :aria-label="i18n.sql.wrapValue" :aria-pressed="wrap" @click="wrap = !wrap">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18M3 11h14a4 4 0 0 1 0 8h-6m3-3-3 3 3 3M3 19h3"/></svg>
        </button>
        <button :title="i18n.sql.copyValue" :aria-label="i18n.sql.copyValue" @click="copyValue">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg>
        </button>
      </header>
      <pre ref="content" tabindex="0" :class="{ wrap, special: value === null || value === '' }">{{ value === '' ? i18n.sql.emptyString : (pretty ? formatted : undefined) ?? value ?? "NULL" }}</pre>
    </template>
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
button:disabled { opacity: .4; }
.space { flex: 1; }
.up { transform: rotate(180deg); }
.view-tabs { flex-wrap: wrap; padding: 0 4px; background: var(--bg-secondary); }
.view-tabs .view-tab { width: auto; height: auto; min-height: 28px; padding: 2px 6px; flex: 0 0 auto; border-radius: 0; border-bottom: 2px solid transparent; }
.view-tab[aria-pressed="true"] { border-color: var(--accent); background: transparent; }
.view-close { margin-left: auto; }
.view-meta { min-height: 27px; font-size: var(--font-size-xs); color: var(--text-secondary); }
.record-fields { overflow: auto; min-height: 0; }
.record-field { display: grid; width: 100%; height: auto; grid-template-columns: minmax(72px, 30%) minmax(0, 1fr); align-items: start; justify-items: start; padding: 6px 9px; gap: 7px; text-align: left; border-radius: 0; border-bottom: 1px solid var(--border-subtle); }
.record-field.active { background: var(--bg-active); }
.field-name { max-width: 100%; overflow-wrap: anywhere; font-size: var(--font-size-xs); }
.field-value { color: var(--text-primary); font: var(--font-size-xs)/1.4 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
.field-value.special { color: var(--text-secondary); font-style: italic; }
@container sql-results (max-width: 620px) {
  .value-grip { display: none; }
  .value-panel { width: 100% !important; height: 45%; min-width: 0; border-top: 1px solid var(--border); }
}
button:hover { background: var(--bg-hover); color: var(--text-primary); }
button[aria-pressed="true"] { background: var(--bg-active); color: var(--accent); }
svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linejoin: round; stroke-linecap: round; }
pre { flex: 1; margin: 0; padding: 8px 10px; overflow: auto; user-select: text; white-space: pre; tab-size: 4; font: var(--font-size-sm)/1.45 var(--font-mono); }
pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
pre.special { color: var(--text-secondary); font-style: italic; }
</style>
