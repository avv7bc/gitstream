<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { FileStatus } from "@/types";
import { useCommit } from "@/composables/useCommit";
import { useCommitDraft } from "@/composables/useRepoTabs";
import { useConflicts } from "@/composables/useConflicts";
import { useDiff } from "@/composables/useDiff";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import { useIndexActivity } from "@/composables/useIndexActivity";
import { logError } from "@/composables/useProgress";
import { useRepo } from "@/composables/useRepo";
import { statusI18nKey, statusLetter } from "./dialogs/dialogParts";

type Side = "unstaged" | "staged";

const props = defineProps<{ showDialogButton?: boolean }>();
const emit = defineEmits<{ committed: []; openDialog: [] }>();
const { repoPath } = useRepo();
const { files, selectedFile, selectedPaths, stageFiles, unstageFiles } = useFiles();
const { diffContext, diffFile, clearDiff } = useDiff();
const { repoState } = useConflicts();
const { commit } = useCommit();
const { indexBusy } = useIndexActivity();
const { i18n } = useI18n();
const messageInput = ref<HTMLTextAreaElement | null>(null);
const error = ref("");
const submitting = ref(false);

const { message, clearDraft } = useCommitDraft();

const staged = computed(() => files.value.filter(file => file.staged === "staged" || file.staged === "partial"));
const unstaged = computed(() => files.value.filter(file => file.staged === "unstaged" || file.staged === "partial"));
const sections = computed(() => [
  { side: "unstaged" as const, files: unstaged.value, title: i18n.value.staging.unstaged, empty: i18n.value.staging.noUnstaged },
  { side: "staged" as const, files: staged.value, title: i18n.value.files.staged, empty: i18n.value.staging.noStaged },
]);
const operationInProgress = computed(() => repoState.value !== "clean"
  || files.value.some(file => file.state === "conflicted"));
const canCommit = computed(() => !!repoPath.value && !!message.value.trim() && staged.value.length > 0
  && !operationInProgress.value && !indexBusy.value && !submitting.value);

watch(repoPath, () => { error.value = ""; });
onMounted(() => {
  if (diffContext.value === "commit") {
    selectedFile.value = null;
    selectedPaths.value = [];
    clearDiff();
  }
});

defineExpose({ focusMessage: () => messageInput.value?.focus() });

function stateOf(file: FileStatus, side: Side) {
  return side === "unstaged" ? file.worktree_state ?? file.state : file.state;
}

function isSelected(path: string, side: Side) {
  return selectedFile.value === path && diffContext.value === side;
}

async function openFile(path: string, side: Side) {
  error.value = "";
  selectedFile.value = path;
  selectedPaths.value = [path];
  try {
    await diffFile(path, side === "staged");
  } catch (reason) {
    if (isSelected(path, side)) error.value = String(reason);
    logError(String(reason));
  }
}

async function move(paths: string[], side: Side) {
  if (!paths.length || indexBusy.value) return;
  error.value = "";
  const repo = repoPath.value;
  try {
    await (side === "staged" ? unstageFiles(paths) : stageFiles(paths));
  } catch (reason) {
    if (repoPath.value === repo) error.value = String(reason);
    logError(String(reason));
  }
}

function movableFiles(list: FileStatus[]) {
  return list.filter(file => file.state !== "conflicted").map(file => file.path);
}

async function submit() {
  const repo = repoPath.value;
  if (!repo || !canCommit.value) return;
  const submittedMessage = message.value;
  submitting.value = true;
  error.value = "";
  try {
    await commit(submittedMessage, false);
  } catch (reason) {
    if (repoPath.value === repo) error.value = String(reason);
    logError(String(reason));
    return;
  } finally {
    submitting.value = false;
  }
  clearDraft(repo, submittedMessage);
  if (repoPath.value !== repo) return;
  if (diffContext.value === "staged") {
    clearDiff();
    selectedFile.value = null;
    selectedPaths.value = [];
  }
  emit("committed");
}

function onMessageKeydown(event: KeyboardEvent) {
  if (props.showDialogButton && event.altKey) return;
  if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    event.stopPropagation();
    void submit();
  }
}
</script>

<template>
  <div class="staging-panel">
    <section v-for="section in sections" :key="section.side" class="staging-group" :data-side="section.side"
      :aria-label="section.title">
      <header class="staging-heading">
        <h2>{{ section.title }} <span class="staging-count">{{ section.files.length }}</span></h2>
        <button type="button" class="staging-action staging-bulk"
          :disabled="indexBusy || !movableFiles(section.files).length"
          @click="move(movableFiles(section.files), section.side)">
          {{ section.side === "staged" ? i18n.staging.unstageAll : i18n.staging.stageAll }}
        </button>
      </header>
      <div class="staging-group-body">
        <ul v-if="section.files.length" class="staging-files">
          <li v-for="file in section.files" :key="file.path" class="staging-row"
            :class="{ 'is-selected': isSelected(file.path, section.side) }">
            <button type="button" class="staging-file" :aria-pressed="isSelected(file.path, section.side)"
              :title="file.path" @click="openFile(file.path, section.side)">
              <span class="staging-state" :data-state="stateOf(file, section.side)"
                :title="i18n.files[statusI18nKey(stateOf(file, section.side))]">
                {{ statusLetter(stateOf(file, section.side)) }}
              </span>
              <span class="staging-path">{{ file.path }}</span>
            </button>
            <button type="button" class="staging-action staging-move"
              :disabled="indexBusy || file.state === 'conflicted'"
              :title="section.side === 'staged' ? i18n.staging.unstage : i18n.staging.stage"
              :aria-label="(section.side === 'staged' ? i18n.staging.unstage : i18n.staging.stage) + ' ' + file.path"
              @click="move([file.path], section.side)">
              {{ section.side === "staged" ? "−" : "+" }}
            </button>
          </li>
        </ul>
        <p v-else class="staging-empty">{{ section.empty }}</p>
      </div>
    </section>

    <form class="staging-form" @submit.prevent="submit">
      <label for="staging-message">{{ i18n.staging.message }}</label>
      <button v-if="showDialogButton" type="button" class="gc-commit-dialog"
        :disabled="submitting || indexBusy || !repoPath" :title="i18n.gitcomet.commitDialog + ' (Ctrl+Alt+Enter)'"
        @click="emit('openDialog')">{{ i18n.gitcomet.commitDialog }}…</button>
      <textarea id="staging-message" ref="messageInput" v-model="message" rows="3"
        :disabled="submitting || !repoPath" :placeholder="i18n.dialog.commit.messagePlaceholder"
        @keydown="onMessageKeydown" />
      <p v-if="error" class="staging-feedback staging-error" role="alert">{{ error }}</p>
      <p v-else-if="operationInProgress" class="staging-feedback">{{ i18n.staging.finishOperation }}</p>
      <button class="staging-submit" type="submit" :disabled="!canCommit">
        {{ submitting ? i18n.staging.committing : i18n.staging.commitStaged }}
      </button>
    </form>
  </div>
</template>

<style scoped>
.staging-panel {
  display: grid;
  grid-template-rows: minmax(76px, 1fr) minmax(76px, 1fr) auto;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  background: var(--bg-secondary);
}
.staging-group {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-bottom: 1px solid var(--border);
}
.staging-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  padding: 4px 10px 4px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-tertiary);
  gap: 8px;
}
.staging-heading h2 {
  margin: 0;
  font-size: var(--font-size-sm);
  font-weight: 650;
}
.staging-count {
  padding-left: 4px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
[data-side="staged"] .staging-heading {
  box-shadow: inset 3px 0 var(--accent);
}
.staging-group-body { overflow: auto; }
.staging-files { margin: 0; padding: 0; list-style: none; }
.staging-row {
  display: flex;
  align-items: stretch;
  min-width: 0;
  background: var(--bg-primary);
}
.staging-row:hover { background: var(--bg-hover); }
.staging-row.is-selected {
  background: var(--bg-active);
  box-shadow: inset 2px 0 var(--accent);
}
.staging-file {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  gap: 8px;
  padding: 4px 8px 4px 12px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.staging-state {
  width: 18px;
  flex: none;
  border-radius: 3px;
  color: var(--text-secondary);
  font: 600 var(--font-size-xs) var(--font-mono);
  text-align: center;
}
.staging-state[data-state="added"], .staging-state[data-state="untracked"] { color: var(--green); }
.staging-state[data-state="modified"] { color: var(--blue); }
.staging-state[data-state="deleted"], .staging-state[data-state="conflicted"] { color: var(--red); }
.staging-state[data-state="renamed"] { color: var(--purple); }
.staging-path {
  overflow: hidden;
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.staging-action {
  flex: none;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.staging-bulk { padding: 3px 6px; font-size: var(--font-size-xs); }
.staging-move { align-self: center; width: 26px; min-height: 24px; margin-right: 8px; }
.staging-action:hover:not(:disabled) {
  border-color: var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
}
.staging-action:disabled, .staging-submit:disabled { opacity: 0.53; cursor: default; }
.staging-empty {
  margin: 0;
  padding: 10px 12px;
  color: var(--text-muted);
  font-size: var(--font-size-sm);
}
.staging-form {
  display: grid;
  min-width: 0;
  gap: 7px;
  padding: 12px;
  background: var(--bg-secondary);
  font-size: var(--font-size-sm);
}
.staging-form label { font-weight: 650; }
.staging-form textarea {
  min-height: 52px;
  max-height: 28vh;
  resize: vertical;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
}
.staging-feedback {
  max-height: 80px;
  overflow: auto;
  margin: 0;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.staging-error { color: var(--red); }
.staging-submit {
  min-height: 32px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--staging-cta-fg, white);
  font: inherit;
  font-weight: 650;
  cursor: pointer;
}
.staging-submit:not(:disabled):hover { background: var(--accent-hover); }
.staging-panel :is(button,textarea):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>
