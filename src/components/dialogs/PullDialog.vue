<script setup lang="ts">
import { ref, computed, onMounted, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useBranches } from "@/composables/useBranches";
import { useFiles } from "@/composables/useFiles";
import { useRepo } from "@/composables/useRepo";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { logError } from "@/composables/useProgress";
import { readPullPreferences, savePullPreferences, type PullMode, type PullRequest, type PullTarget } from "@/composables/usePull";
import ConflictPreview from "@/components/ConflictPreview.vue";
import DialogSubtitle from "./DialogSubtitle.vue";
import DialogFooterCmd from "./DialogFooterCmd.vue";
import { gitCmd } from "./dialogParts";

const props = defineProps<{ initialMode?: PullMode | null; syncTarget?: Pick<PullTarget, "branch" | "reference"> | null }>();
const emit = defineEmits<{
  close: [];
  pull: [request: PullRequest];
  fetch: [remote: string];
}>();

const { remotes, remoteUrls, branches } = useBranches();
const { files } = useFiles();
const { repoPath, repoInfo } = useRepo();
const { i18n } = useI18n();

const target = ref<PullTarget | null>(null);
const loadingTarget = ref(false);
const selectedRemote = ref("");
const pullMode = ref<PullMode>("merge");
const saveChanges = ref(false);
const includeUntracked = ref(true);
const remember = ref(false);
const dialogRef = ref<HTMLElement | null>(null);
const { dragStyle, onDragStart } = useDraggable();

const fetchChoices = computed(() => {
  const values = [...remotes.value];
  if (target.value && !values.includes(target.value.remote)) values.unshift(target.value.remote);
  return values;
});
const targetMatchesSync = computed(() => !props.syncTarget
  || (target.value?.branch === props.syncTarget.branch && target.value.reference === props.syncTarget.reference));
const targetApplies = computed(() => targetMatchesSync.value && target.value?.remote === selectedRemote.value);
const targetLabel = computed(() => target.value?.reference.replace(/^refs\/(remotes|heads)\//, "") ?? "");
const behindCount = computed(() => {
  const current = branches.value.find(branch => branch.is_current);
  return current?.upstream === targetLabel.value ? current.behind : 0;
});

watch(repoPath, path => {
  if (!path) return;
  const preferences = readPullPreferences(path);
  pullMode.value = props.initialMode ?? preferences.mode;
  saveChanges.value = preferences.saveChanges;
  includeUntracked.value = preferences.includeUntracked;
  remember.value = false;
}, { immediate: true });

watch([repoPath, () => repoInfo.value?.current_branch], async ([path], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  target.value = null;
  if (!path) return;
  loadingTarget.value = true;
  try {
    const next = await invoke<PullTarget | null>("get_pull_target", { repoPath: path });
    if (current) target.value = next;
  } catch (error) {
    if (current) logError(String(error));
  } finally {
    if (current) {
      selectedRemote.value = target.value?.remote ?? (remotes.value.includes("origin") ? "origin" : remotes.value[0] ?? "");
      loadingTarget.value = false;
    }
  }
}, { immediate: true });

// Превью команд (опциональный хук скина) — как do_pull: [stash] → fetch --tags
// <remote> → merge / merge --ff-only / rebase на upstream.
const footerCmd = computed(() => {
  if (!targetApplies.value || !target.value) return null;
  const parts: string[] = [];
  if (saveChanges.value) parts.push(gitCmd("stash", "push", includeUntracked.value && "--include-untracked"));
  if (target.value.remote !== ".") parts.push(gitCmd("fetch", "--tags", target.value.remote));
  const incoming = targetLabel.value;
  parts.push(pullMode.value === "rebase" ? gitCmd("rebase", incoming)
    : gitCmd("merge", pullMode.value === "ff-only" && "--ff-only", incoming));
  return parts.join(" && ");
});

function handlePull() {
  const path = repoPath.value;
  const destination = target.value;
  if (!path || !destination || !targetApplies.value || loadingTarget.value) return;
  if (remember.value) savePullPreferences(path, {
    mode: pullMode.value,
    saveChanges: saveChanges.value,
    includeUntracked: includeUntracked.value,
  });
  emit("pull", {
    target: destination,
    mode: pullMode.value,
    stash: saveChanges.value ? { includeUntracked: includeUntracked.value } : undefined,
  });
}

function handleFetch() {
  if (selectedRemote.value && selectedRemote.value !== ".") emit("fetch", selectedRemote.value);
}

onMounted(() => dialogRef.value?.focus());
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal-dialog pull-dialog" :style="dragStyle" @keydown.enter.prevent="handlePull" @keydown.escape="$emit('close')" tabindex="-1" ref="dialogRef">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.dialog.pull.title }}</h3>
        <DialogSubtitle />
        <button class="close-btn" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <div class="hero">
          <div class="hero-text">
            <h4 class="hero-heading">{{ i18n.dialog.pull.heading }}</h4>
            <p class="hero-description">{{ i18n.dialog.pull.description }}</p>
          </div>
          <div class="hero-icon" aria-hidden="true">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3v10" />
              <path d="M7 9l5 5 5-5" />
              <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
            </svg>
          </div>
        </div>

        <div class="fetch-from-row">
          <label class="fetch-from-label" for="pull-remote-select">{{ i18n.dialog.pull.fetchFrom }}</label>
          <select id="pull-remote-select" v-model="selectedRemote" class="form-select fetch-from-select">
            <option v-for="r in fetchChoices" :key="r" :value="r">
              {{ r }}{{ remoteUrls.find(x => x.name === r)?.url ? ` (${remoteUrls.find(x => x.name === r)!.url})` : "" }}
            </option>
          </select>
        </div>

        <p v-if="targetApplies" class="behind-info">
          {{ i18n.dialog.pull.upstream }} <strong>{{ targetLabel }}</strong>
          <span v-if="behindCount"> · {{ i18n.dialog.pull.behind.replace("{count}", String(behindCount)) }}</span>
        </p>
        <p v-else-if="!loadingTarget" class="behind-info">{{ targetMatchesSync ? i18n.dialog.pull.noUpstream : i18n.dialog.pull.syncTargetMismatch }}</p>

        <div v-if="targetApplies" class="pull-options">
          <div class="form-group">
            <label class="form-label">{{ i18n.dialog.pull.mode }}</label>
            <div class="radio-group seg-control" role="radiogroup" :aria-label="i18n.dialog.pull.mode">
              <label class="radio-label">
                <input type="radio" v-model="pullMode" value="merge" />
                <span>{{ i18n.dialog.pull.merge }}</span>
              </label>
              <label class="radio-label">
                <input type="radio" v-model="pullMode" value="rebase" />
                <span>{{ i18n.dialog.pull.rebase }}</span>
              </label>
              <label class="radio-label">
                <input type="radio" v-model="pullMode" value="ff-only" />
                <span>{{ i18n.dialog.pull.fastForwardOnly }}</span>
              </label>
            </div>
          </div>
          <p v-if="files.length && !saveChanges" class="behind-info">{{ i18n.dialog.pull.localChanges }}</p>
          <label class="pull-option">
            <input type="checkbox" v-model="saveChanges" />
            <span>{{ i18n.dialog.pull.saveChanges }}</span>
          </label>
          <label v-if="saveChanges" class="pull-option nested-option">
            <input type="checkbox" v-model="includeUntracked" />
            <span>{{ i18n.dialog.pull.includeUntracked }}</span>
          </label>
          <label class="pull-option">
            <input type="checkbox" v-model="remember" />
            <span>{{ i18n.dialog.pull.remember }}</span>
          </label>
          <ConflictPreview v-if="target" :reference="target.reference" :mode="pullMode" />
        </div>
      </div>

      <div class="dialog-footer">
        <DialogFooterCmd :cmd="footerCmd" />
        <button class="btn btn-secondary" @click="$emit('close')">{{ i18n.dialog.pull.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd></button>
        <button class="btn btn-primary" :disabled="!targetApplies || loadingTarget" @click="handlePull">{{ saveChanges ? i18n.dialog.pull.saveAndPull : i18n.dialog.pull.pull }}<kbd class="btn-kbd" aria-hidden="true">↵</kbd></button>
        <button class="btn btn-secondary" :disabled="!selectedRemote || selectedRemote === '.'" @click="handleFetch">{{ i18n.dialog.pull.fetch }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pull-dialog {
  width: 520px;
}

.hero {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding-bottom: 14px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--border-subtle);
}
.hero-text {
  flex: 1;
  min-width: 0;
}
.hero-heading {
  font-size: 17px;
  font-weight: 600;
  margin: 0 0 6px;
  color: var(--text-primary);
  line-height: 1.25;
}
.hero-description {
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  margin: 0;
  line-height: 1.4;
}
.hero-icon {
  flex-shrink: 0;
  color: var(--green);
  display: flex;
  align-items: flex-end;
  padding-top: 4px;
}

.fetch-from-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.fetch-from-label {
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  flex-shrink: 0;
}
.fetch-from-select {
  flex: 1;
  min-width: 0;
}

.pull-option {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
}
.pull-option input {
  accent-color: var(--accent);
}

.pull-options {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.nested-option {
  margin-left: 22px;
}

.radio-group {
  display: flex;
  gap: 16px;
}

.radio-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-sm);
  cursor: pointer;
}
.radio-label input {
  accent-color: var(--accent);
}

.behind-info {
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  margin: 12px 0 0;
}
.behind-info strong {
  color: var(--text-secondary);
}
</style>
