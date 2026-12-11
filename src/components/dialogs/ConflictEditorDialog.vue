<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { parseConflict, resolvedConflict, type ConflictBlock } from "@/utils/conflictBlocks";

interface ConflictDocument {
  revision: string;
  text: string;
  base: string | null;
}

const props = defineProps<{ repoPath: string; path: string; rebasing: boolean }>();
const emit = defineEmits<{ close: []; saved: [] }>();
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

const dialog = ref<HTMLElement | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref("");
const source = ref<ConflictDocument | null>(null);
const sections = ref<ReturnType<typeof parseConflict>>([]);
const blocks = computed(() => sections.value.filter((section): section is ConflictBlock => typeof section !== "string"));
const wholeText = ref("");
const complete = computed(() => blocks.value.filter((block) => block.result !== null).length);
const result = computed(() => blocks.value.length ? resolvedConflict(sections.value) : wholeText.value);
const oursLabel = computed(() => props.rebasing ? i18n.value.conflict.rebaseOurs : i18n.value.conflict.ours);
const theirsLabel = computed(() => props.rebasing ? i18n.value.conflict.rebaseTheirs : i18n.value.conflict.theirs);

function normalizeEditedText(text: string): string {
  const original = source.value?.text;
  return original?.includes("\r\n") && !original.replaceAll("\r\n", "").includes("\n")
    ? text.replace(/\r?\n/g, "\r\n")
    : text;
}

onMounted(async () => {
  dialog.value?.focus();
  try {
    const document = await invoke<ConflictDocument>("get_conflict_document", {
      repoPath: props.repoPath,
      file: props.path,
    });
    source.value = document;
    sections.value = parseConflict(document.text);
    wholeText.value = document.text;
  } catch (reason) {
    error.value = String(reason);
  } finally {
    loading.value = false;
  }
});

async function save() {
  if (!source.value || result.value === null || saving.value) return;
  error.value = "";
  saving.value = true;
  try {
    await invoke("do_save_conflict_document", {
      repoPath: props.repoPath,
      file: props.path,
      revision: source.value.revision,
      text: result.value,
    });
    emit("saved");
  } catch (reason) {
    error.value = String(reason);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="modal-overlay" @click.self="!saving && $emit('close')">
    <div
      ref="dialog"
      class="modal-dialog conflict-editor"
      :style="dragStyle"
      role="dialog"
      aria-modal="true"
      :aria-label="i18n.conflict.editor"
      tabindex="-1"
      @keydown.escape.stop="!saving && $emit('close')"
    >
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.conflict.editor }}</h3>
        <button class="close-btn" :disabled="saving" :aria-label="i18n.dialog.confirm.cancel" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
        </button>
      </div>
      <div class="dialog-body conflict-editor-body">
        <p class="editor-path" :title="path">{{ path }}</p>
        <p v-if="error" class="editor-error" role="alert">{{ error }}</p>
        <p v-if="loading">{{ i18n.conflict.loading }}</p>
        <template v-if="source">
          <details v-if="source.base !== null && !blocks.some(block => block.base !== null)">
            <summary>{{ i18n.conflict.baseFile }}</summary>
            <pre>{{ source.base }}</pre>
          </details>
          <label v-if="!blocks.length" class="result-label">
            {{ i18n.conflict.result }}
            <textarea :value="wholeText" rows="12" spellcheck="false"
              @input="wholeText = normalizeEditedText(($event.target as HTMLTextAreaElement).value)" />
          </label>
          <section v-for="(block, index) in blocks" :key="index" class="editor-block">
            <h4>{{ i18n.conflict.block }} {{ index + 1 }}</h4>
            <div class="conflict-sides">
              <div>
                <strong>{{ oursLabel }}</strong>
                <pre>{{ block.ours }}</pre>
                <button class="btn btn-secondary" @click="block.result = block.ours">{{ i18n.conflict.useOurs }}</button>
              </div>
              <div v-if="block.base !== null">
                <strong>{{ i18n.conflict.base }}</strong>
                <pre>{{ block.base }}</pre>
              </div>
              <div>
                <strong>{{ theirsLabel }}</strong>
                <pre>{{ block.theirs }}</pre>
                <button class="btn btn-secondary" @click="block.result = block.theirs">{{ i18n.conflict.useTheirs }}</button>
              </div>
            </div>
            <div class="editor-options">
              <button class="btn btn-secondary" @click="block.result = block.ours + block.theirs">{{ i18n.conflict.useBoth }}</button>
              <button v-if="block.result === null" class="btn btn-secondary" @click="block.result = ''">{{ i18n.conflict.editResult }}</button>
            </div>
            <label v-if="block.result !== null" class="result-label">
              {{ i18n.conflict.result }}
              <textarea :value="block.result" rows="4" spellcheck="false"
                @input="block.result = normalizeEditedText(($event.target as HTMLTextAreaElement).value)" />
            </label>
          </section>
        </template>
      </div>
      <div class="dialog-footer">
        <span v-if="blocks.length" class="editor-progress" aria-live="polite">{{ complete }} / {{ blocks.length }} {{ i18n.conflict.resolved }}</span>
        <button class="btn btn-secondary" :disabled="saving" @click="$emit('close')">{{ i18n.dialog.confirm.cancel }}</button>
        <button class="btn btn-primary" :disabled="!source || result === null || saving" @click="save">{{ i18n.conflict.saveStage }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.conflict-editor { width: min(940px, 94vw); max-height: 88vh; display: flex; flex-direction: column; }
.conflict-editor-body { min-height: 0; overflow: auto; }
.editor-path { color: var(--text-muted); overflow-wrap: anywhere; font-family: var(--font-mono); }
.editor-error { color: var(--red); }
.editor-block { border-top: 1px solid var(--border-subtle); padding-block: 12px; }
.editor-block h4 { margin: 0 0 8px; }
.conflict-sides { display: flex; flex-wrap: wrap; gap: 8px; }
.conflict-sides > div { flex: 1 1 150px; min-width: 0; }
pre, textarea {
  width: 100%;
  box-sizing: border-box;
  overflow: auto;
  background: var(--bg-tertiary);
  color: var(--text-primary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  padding: 6px 8px;
  font: var(--font-size-sm) var(--font-mono);
  tab-size: 4;
}
pre { min-height: 2rem; max-height: 12rem; white-space: pre; margin-block: 4px; }
textarea { resize: vertical; }
.editor-options { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 8px; }
.result-label { display: block; font-size: var(--font-size-sm); color: var(--text-secondary); }
.editor-progress { margin-right: auto; color: var(--text-muted); }
</style>
