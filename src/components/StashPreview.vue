<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useLog } from "@/composables/useLog";
import { invoke } from "@/composables/useProgress";
import type { FileDiff, StashEntry, StashPreviewMode } from "@/types";

interface StashFile {
  path: string;
  untracked: boolean;
}

const props = defineProps<{ repoPath: string; stash: StashEntry; stashes: StashEntry[] }>();
const emit = defineEmits<{ close: []; select: [stash: StashEntry] }>();
const { i18n } = useI18n();
const t = computed(() => i18n.value.stashPreview);
const { selectedCommit } = useLog();
const compare = selectedCommit.value === "__worktree__" ? null : selectedCommit.value;
const mode = defineModel<StashPreviewMode>("mode", { required: true });
const workspace = ref<HTMLElement | null>(null);
const search = ref("");
const shownStashes = computed(() => {
  const query = search.value.toLowerCase().trim();
  return props.stashes.filter((stash) => `stash@{${stash.index}} ${stash.message} ${stash.date}`.toLowerCase().includes(query));
});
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

onMounted(() => workspace.value?.focus());
</script>

<template>
  <section ref="workspace" class="stash-preview" aria-labelledby="stash-preview-title" tabindex="-1">
      <header class="stash-workspace-header">
        <button type="button" class="btn btn-secondary stash-back" @click="emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none"
            stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m9 4-4 4 4 4m-4-4h8" />
          </svg>
          {{ t.history }}
        </button>
        <h2 id="stash-preview-title">{{ i18n.branches.stashes }}</h2>
        <select v-model="mode" class="form-input" :aria-label="t.compare">
          <option value="saved">{{ t.saved }}</option>
          <option value="staged">{{ t.staged }}</option>
          <option value="unstaged">{{ t.unstaged }}</option>
          <option value="head">{{ t.head }}</option>
          <option v-if="compare" value="selected">{{ t.selected }} ({{ compare.slice(0, 7) }})</option>
        </select>
      </header>
      <div class="stash-preview-body">
        <section class="stash-preview-sidebar" :aria-label="t.files">
          <div class="stash-list-search">
            <input v-model="search" class="form-input" type="search" :placeholder="t.search" :aria-label="t.search" />
          </div>
          <div class="stash-entry-list">
            <button type="button" v-for="entry in shownStashes" :key="entry.oid" class="stash-entry"
              :aria-pressed="entry.oid === stash.oid" :title="entry.message" @click="emit('select', entry)">
              <span class="stash-entry-meta">
                <code>stash@{<span>{{ entry.index }}</span>}</code><span>{{ entry.date }}</span>
              </span>
              <span class="stash-entry-message">{{ entry.message }}</span>
            </button>
            <div v-if="!shownStashes.length" class="preview-note">{{ t.noStashes }}</div>
          </div>
          <div class="stash-pane-header">
            <span>{{ t.files }} <code class="stash-preview-id">{{ stash.oid.slice(0, 7) }}</code></span>
            <span v-if="!loadingFiles && !listError" class="stash-preview-count">{{ files.length }}</span>
          </div>
          <div class="stash-preview-files">
            <div v-if="listError" class="preview-note" role="alert">{{ listError }}</div>
            <div v-else-if="loadingFiles" class="preview-note" role="status">{{ t.loading }}</div>
            <div v-else-if="!files.length" class="preview-note">{{ t.empty }}</div>
            <button v-for="file in files" :key="`${file.untracked}:${file.path}`"
              type="button" class="stash-file" :aria-pressed="selected === file"
              :title="file.path" @click="selected = file">
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none"
                stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 1.5h5.5L13 5v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z M9.5 1.5V5H13" />
              </svg>
              <span class="stash-file-label">
                <span class="stash-file-name">{{ file.path.slice(file.path.lastIndexOf("/") + 1) }}</span>
                <span v-if="file.path.includes('/')" class="stash-file-directory">
                  {{ file.path.slice(0, file.path.lastIndexOf("/")) }}
                </span>
              </span>
              <span v-if="file.untracked" class="stash-untracked" :title="t.untracked"
                :aria-label="t.untracked">+</span>
            </button>
          </div>
        </section>

        <section class="stash-preview-patch" :aria-label="selected?.path || t.diff">
          <div class="stash-pane-header stash-patch-header">
            <span :title="selected?.path">{{ selected?.path || t.diff }}</span>
            <span v-if="diff && !diff.binary && diff.hunks.length" class="stash-change-count">
              <span class="added-count">+{{ diff.insertions }}</span>
              <span class="removed-count">−{{ diff.deletions }}</span>
            </span>
          </div>
          <div class="stash-preview-diff" :key="selected ? `${selected.untracked}:${selected.path}` : undefined">
            <div v-if="diffError" class="preview-note" role="alert">{{ diffError }}</div>
            <div v-else-if="loadingDiff" class="preview-note" role="status">{{ t.loading }}</div>
            <template v-else-if="diff">
              <div v-if="diff.binary" class="preview-note">{{ t.binary }}</div>
              <pre v-else-if="!diff.hunks.length" class="preview-note">{{ diff.header }}</pre>
              <div v-else class="stash-patch">
                <div v-for="(hunk, idx) in diff.hunks" :key="idx" class="stash-hunk">
                  <div class="stash-hunk-header">{{ hunk.header }}</div>
                  <div v-for="(line, lineIndex) in hunk.lines" :key="lineIndex" class="stash-line" :class="line.kind">
                    <span class="stash-line-no">{{ line.old_lineno }}</span>
                    <span class="stash-line-no">{{ line.new_lineno }}</span>
                    <span class="stash-line-sign">{{ line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " " }}</span>
                    <span class="stash-line-content">{{ line.content }}</span>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </section>
      </div>
  </section>
</template>

<style scoped>
.stash-preview {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-primary);
}
.stash-workspace-header {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 42px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
}
.stash-back { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.stash-workspace-header h2 {
  flex: 1;
  margin: 0;
  font-size: var(--font-size-sm);
  font-weight: 600;
}
.stash-workspace-header select { width: auto; max-width: 48%; }
.stash-preview-id,
.stash-change-count {
  flex: none;
  color: var(--text-muted);
  font: var(--font-size-xs)/1.4 var(--font-mono);
}
.stash-entry-message,
.stash-patch-header > span:first-child,
.stash-file-name,
.stash-file-directory {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stash-preview-body {
  display: grid;
  grid-template-columns: minmax(135px, clamp(200px, 30%, 310px)) minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  border-top: 1px solid var(--border-subtle);
}
.stash-preview-sidebar,
.stash-preview-patch {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.stash-preview-sidebar {
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-subtle);
}
.stash-pane-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  padding: 0 10px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-xs);
  font-weight: 600;
}
.stash-patch-header { font-family: var(--font-mono); }
.stash-preview-count { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.stash-list-search { padding: 4px 6px; border-bottom: 1px solid var(--border-subtle); }
.stash-list-search input { width: 100%; }
.stash-entry-list {
  flex: 0 1 43%;
  min-height: 56px;
  overflow: auto;
  border-bottom: 1px solid var(--border-subtle);
}
.stash-entry {
  display: grid;
  gap: 4px;
  width: 100%;
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  padding: 6px 8px;
  color: var(--text-primary);
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.stash-entry:hover { background: var(--bg-hover); }
.stash-entry[aria-pressed="true"] {
  box-shadow: inset 2px 0 var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-secondary));
}
.stash-entry-meta {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  color: var(--text-muted);
  font-size: var(--font-size-xs);
}
.stash-entry-meta code { color: var(--accent); }
.stash-entry-message { font-size: var(--font-size-sm); }
.stash-preview-files { flex: 1; min-height: 0; overflow: auto; padding: 4px; }
.stash-file {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 7px;
  min-height: 34px;
  padding: 5px 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.stash-file:hover { background: var(--bg-hover); }
.stash-file[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-secondary));
}
.stash-file:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.stash-file svg { flex: none; color: var(--text-muted); }
.stash-file-label {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-sm);
  line-height: 1.35;
}
.stash-file-directory { font-size: var(--font-size-xs); color: var(--text-muted); }
.stash-untracked, .added-count { color: var(--green); }
.removed-count { color: var(--red); }
.stash-change-count { display: inline-flex; gap: 8px; }
.stash-preview-diff { flex: 1; min-height: 0; overflow: auto; }
.stash-patch {
  min-width: max-content;
  font: var(--font-size-diff)/1.55 var(--font-mono);
}
.stash-hunk-header {
  padding: 3px 8px;
  background: var(--bg-secondary);
  border-block: 1px solid var(--border-subtle);
  color: var(--text-muted);
  white-space: pre;
}
.stash-line {
  display: grid;
  grid-template-columns: 5ch 5ch 2.5ch minmax(0, 1fr);
  padding-right: 8px;
  min-height: 1.55em;
  white-space: pre;
}
.stash-line-no { text-align: right; color: var(--text-muted); user-select: none; }
.stash-line-sign { text-align: right; padding-right: .5ch; user-select: none; }
.stash-line-content { tab-size: 4; }
.stash-line.added { background: var(--diff-added-line); }
.stash-line.removed { background: var(--diff-removed-line); }
.stash-line.added .stash-line-sign { color: var(--green); }
.stash-line.removed .stash-line-sign { color: var(--red); }
.preview-note { padding: 10px; color: var(--text-secondary); overflow-wrap: anywhere; }
</style>
