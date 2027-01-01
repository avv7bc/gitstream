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
const emit = defineEmits<{ run: [query: string]; script: [query: string] }>();
const element = ref<HTMLElement | null>(null);
const language = new Compartment();
const highlighting = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword], color: "var(--blue)" },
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
        Prec.highest(keymap.of([
          { key: "Mod-Enter", run: () => { run(); return true; } },
          { key: "Mod-Shift-Enter", run: () => { emit("script", selectedQuery().trim() || model.value); return true; } },
        ])),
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

function objectName() {
  const state = editor?.state;
  if (!state) return "";
  const word = state.wordAt(state.selection.main.head);
  return selectedQuery().trim() || (word ? state.sliceDoc(word.from,word.to) : "");
}

function navigate(position:number) {
  if (!editor) return;
  const anchor=Math.min(Math.max(0,position),editor.state.doc.length);
  editor.dispatch({selection:{anchor},scrollIntoView:true});
  editor.focus();
}
function navigateLine(line:number) {
  if (!editor) return;
  navigate(editor.state.doc.line(Math.min(Math.max(1,line),editor.state.doc.lines)).from);
}
defineExpose({ run, selectedQuery, objectName, navigate, navigateLine, focus: () => editor?.focus() });
</script>

<template>
  <div ref="element" class="sql-editor" />
</template>

<style scoped>
.sql-editor { flex: 1; min-height: 4em; min-width: 0; overflow: hidden; background: var(--bg-primary); }
.sql-editor :deep(.cm-editor) { height: 100%; color: var(--text-primary); }
.sql-editor :deep(.cm-editor.cm-focused) { outline: 1px solid var(--accent); outline-offset: -1px; }
.sql-editor :deep(.cm-scroller) { font-family: var(--font-mono); font-size: var(--font-size-diff); }
.sql-editor :deep(.cm-content) { caret-color: var(--text-primary); padding-block: 6px; }
.sql-editor :deep(.cm-editor .cm-gutters) { background: var(--bg-secondary); color: var(--text-secondary); border-color: var(--border-subtle); }
/* CodeMirror рисует выделение под текстом и фоном активной строки. */
.sql-editor :deep(.cm-editor .cm-activeLine) { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.sql-editor :deep(.cm-editor .cm-activeLineGutter) { background: var(--bg-hover); }
.sql-editor :deep(.cm-selectionBackground) { background: color-mix(in srgb, var(--accent) 35%, transparent) !important; }
.sql-editor :deep(.cm-editor :is(.cm-panels, .cm-tooltip, .cm-foldPlaceholder)) {
  color: var(--text-primary);
  background: var(--bg-secondary);
  border-color: var(--border);
}
.sql-editor :deep(.cm-editor .cm-tooltip-autocomplete [aria-selected="true"]) { background: var(--bg-active); color: var(--text-primary); }
.sql-editor :deep(.cm-editor .cm-tooltip-autocomplete ul) { font-family: var(--font-mono); }
.sql-editor :deep(.cm-panels :is(.cm-button, .cm-textfield)) {
  font-size: var(--font-size-xs);
  color: var(--text-primary);
  background: var(--bg-tertiary);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.sql-editor :deep(.cm-panels .cm-button:hover) { background: var(--bg-hover); }
.sql-editor :deep(.cm-panels .cm-textfield:focus) { border-color: var(--accent); }
.sql-editor :deep(.cm-editor :is(.cm-searchMatch, .cm-selectionMatch)) { background: color-mix(in srgb, var(--yellow) 25%, transparent); }
.sql-editor :deep(.cm-editor .cm-searchMatch-selected) { outline: 1px solid var(--yellow); }
.sql-editor :deep(.cm-cursor) { border-left-color: var(--text-primary); }
</style>
