<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { sql, PostgreSQL, SQLite, StandardSQL } from "@codemirror/lang-sql";
import type { SqlEngine } from "@/utils/sourceTree";

const props = defineProps<{
  engine: SqlEngine;
  title: string;
  schema: Record<string, string[]>;
}>();
const model = defineModel<string>({ required: true });
const emit = defineEmits<{ run: [query: string] }>();
const element = ref<HTMLElement | null>(null);
const language = new Compartment();
const highlighting = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword], color: "var(--accent)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--yellow)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--green)" },
  { tag: tags.comment, color: "var(--text-secondary)", fontStyle: "italic" },
]);
let editor: EditorView | undefined;

const syntax = () => sql({
  dialect: props.engine === "postgres" ? PostgreSQL : props.engine === "sqlite" ? SQLite : StandardSQL,
  schema: props.schema,
  upperCaseKeywords: true,
});

function selectedQuery() {
  return editor?.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to) ?? "";
}

function run() {
  emit("run", selectedQuery().trim() || model.value);
}

onMounted(() => {
  if (!element.value) return;
  editor = new EditorView({
    parent: element.value,
    state: EditorState.create({
      doc: model.value,
      extensions: [
        Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => { run(); return true; } }])),
        basicSetup,
        syntaxHighlighting(highlighting),
        language.of(syntax()),
        EditorView.contentAttributes.of({ "aria-label": props.title }),
        EditorView.updateListener.of(update => {
          if (update.docChanged) model.value = update.state.doc.toString();
        }),
      ],
    }),
  });
});
watch(model, text => {
  if (editor && editor.state.doc.toString() !== text) {
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
  }
});
watch(() => [props.engine, props.schema], () => editor?.dispatch({ effects: language.reconfigure(syntax()) }));
onUnmounted(() => editor?.destroy());

defineExpose({ run, focus: () => editor?.focus() });
</script>

<template>
  <div ref="element" class="sql-editor" />
</template>

<style scoped>
.sql-editor { flex: 1; min-height: 120px; min-width: 0; overflow: hidden; background: var(--bg-primary); }
.sql-editor :deep(.cm-editor) { height: 100%; color: var(--text-primary); }
.sql-editor :deep(.cm-scroller) { font-family: var(--font-mono, monospace); font-size: var(--font-size-sm); }
.sql-editor :deep(.cm-content) { caret-color: var(--text-primary); padding-block: 9px; }
.sql-editor :deep(.cm-gutters) { background: var(--bg-surface); color: var(--text-secondary); border-color: var(--border); }
.sql-editor :deep(.cm-activeLine), .sql-editor :deep(.cm-activeLineGutter) { background: var(--bg-hover); }
.sql-editor :deep(.cm-selectionBackground) { background: color-mix(in srgb, var(--accent) 35%, transparent) !important; }
.sql-editor :deep(.cm-tooltip) { color: var(--text-primary); background: var(--bg-surface); border-color: var(--border); }
.sql-editor :deep(.cm-tooltip-autocomplete [aria-selected="true"]) { background: var(--accent); color: var(--bg-primary); }
.sql-editor :deep(.cm-cursor) { border-left-color: var(--text-primary); }
</style>
