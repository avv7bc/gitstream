<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { useLog } from "@/composables/useLog";
import { invoke } from "@/composables/useProgress";
import type { FileDiff, StashEntry } from "@/types";

interface StashFile {
  path: string;
  untracked: boolean;
}

const props = defineProps<{ repoPath: string; stash: StashEntry }>();
const emit = defineEmits<{ close: [] }>();
const { i18n } = useI18n();
const t = computed(() => i18n.value.stashPreview);
const { dragStyle, onDragStart } = useDraggable();
const { selectedCommit } = useLog();
const compare = selectedCommit.value === "__worktree__" ? null : selectedCommit.value;
const mode = ref<"saved" | "staged" | "unstaged" | "head" | "selected">("saved");
const dialog = ref<HTMLElement | null>(null);
const files = ref<StashFile[]>([]);
const selected = ref<StashFile | null>(null);
const diff = ref<FileDiff | null>(null);
const loadingFiles = ref(false);
const loadingDiff = ref(false);
const listError = ref("");
const diffError = ref("");

const args = computed(() => ({
  repoPath: props.repoPath,
  oid: props.stash.oid,
  mode: mode.value,
  compare,
}));

watch(args, async (params, _, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  files.value = [];
  selected.value = null;
  listError.value = "";
  loadingFiles.value = true;
  try {
    const result = await invoke<StashFile[]>("get_stash_files", params, { silent: true });
    if (active) {
      files.value = result;
      selected.value = result[0] ?? null;
    }
  } catch (error) {
    if (active) listError.value = String(error);
  } finally {
    if (active) loadingFiles.value = false;
  }
}, { immediate: true });

watch(selected, async (file, _, onCleanup) => {
  diff.value = null;
  diffError.value = "";
  loadingDiff.value = !!file;
  if (!file) return;
  let active = true;
  onCleanup(() => { active = false; });
  try {
    const result = await invoke<FileDiff>("get_stash_file_diff", { ...args.value, file }, { silent: true });
    if (active) diff.value = result;
  } catch (error) {
    if (active) diffError.value = String(error);
  } finally {
    if (active) loadingDiff.value = false;
  }
});

onMounted(() => dialog.value?.focus());
</script>

<template>
  <div class="modal-overlay" @keydown.esc.stop="emit('close')">
    <div ref="dialog" class="modal-dialog stash-preview-dialog" role="dialog" aria-modal="true"
      aria-labelledby="stash-preview-title" tabindex="-1" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3 id="stash-preview-title">{{ t.title }}</h3>
        <button class="close-btn" :aria-label="i18n.dialog.fileHistory.close" @click="emit('close')">×</button>
      </div>
      <div class="stash-preview-controls">
        <span class="stash-preview-subject" :title="stash.message">{{ stash.message }}</span>
        <label>
          {{ t.compare }}
          <select v-model="mode" class="form-input">
            <option value="saved">{{ t.saved }}</option>
            <option value="staged">{{ t.staged }}</option>
            <option value="unstaged">{{ t.unstaged }}</option>
            <option value="head">{{ t.head }}</option>
            <option v-if="compare" value="selected">{{ t.selected }} ({{ compare.slice(0, 7) }})</option>
          </select>
        </label>
      </div>
      <div class="stash-preview-body">
        <div class="stash-preview-files">
          <div v-if="listError" class="preview-note" role="alert">{{ listError }}</div>
          <div v-else-if="loadingFiles" class="preview-note" role="status">{{ t.loading }}</div>
          <div v-else-if="!files.length" class="preview-note">{{ t.empty }}</div>
          <button v-for="file in files" :key="`${file.untracked}:${file.path}`"
            :aria-pressed="selected === file" :class="{ selected: selected === file }"
            :title="file.path" @click="selected = file">
            <span v-if="file.untracked" :title="t.untracked">? </span>{{ file.path }}
          </button>
        </div>
        <div class="stash-preview-diff" :key="selected?.path">
          <div v-if="diffError" class="preview-note" role="alert">{{ diffError }}</div>
          <div v-else-if="loadingDiff" class="preview-note" role="status">{{ t.loading }}</div>
          <template v-else-if="diff">
            <div v-if="diff.binary" class="preview-note">{{ t.binary }}</div>
            <pre v-else-if="!diff.hunks.length" class="preview-note">{{ diff.header }}</pre>
            <pre v-else v-for="(hunk, idx) in diff.hunks" :key="idx" class="stash-hunk"><span class="stash-hunk-header">{{ hunk.header }}</span><span v-for="(line, lineIndex) in hunk.lines" :key="lineIndex" :class="line.kind">{{ line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " " }}{{ line.content }}</span></pre>
          </template>
        </div>
      </div>
      <div class="dialog-footer">
        <button class="btn btn-secondary" @click="emit('close')">{{ i18n.dialog.fileHistory.close }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stash-preview-dialog {
  display: flex;
  flex-direction: column;
  width: min(940px, 94vw);
  max-width: 94vw;
  height: min(620px, 88vh);
}
.stash-preview-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
}
.stash-preview-subject {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stash-preview-controls .form-input { width: auto; }
.stash-preview-body {
  display: flex;
  flex: 1;
  min-height: 0;
  border-block: 1px solid var(--border-subtle);
}
.stash-preview-files {
  flex: 0 0 32%;
  min-width: 0;
  overflow: auto;
  border-right: 1px solid var(--border-subtle);
}
.stash-preview-files button {
  display: block;
  width: 100%;
  border: 0;
  padding: 5px 8px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.stash-preview-files button:hover,
.stash-preview-files button.selected { background: var(--bg-hover); }
.stash-preview-files button.selected { box-shadow: inset 2px 0 var(--accent); }
.stash-preview-diff { flex: 1; min-width: 0; overflow: auto; }
.stash-hunk {
  margin: 0 0 4px;
  min-width: max-content;
  font: var(--font-size-diff)/1.5 var(--font-mono);
}
.stash-hunk span {
  display: block;
  min-height: 1.5em;
  padding: 0 8px;
}
.stash-hunk-header { background: var(--bg-secondary); color: var(--text-muted); }
.stash-hunk .added { background: var(--diff-added-line); }
.stash-hunk .removed { background: var(--diff-removed-line); }
.preview-note { padding: 8px; color: var(--text-secondary); }
</style>
