<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useConflicts } from "@/composables/useConflicts";
import { logError } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useRepo } from "@/composables/useRepo";
import ConflictEditorDialog from "./ConflictEditorDialog.vue";
import NoticeDialog from "./NoticeDialog.vue";

defineProps<{ open: boolean; conflicted: string[] }>();
const emit = defineEmits<{ changed: []; close: [] }>();

const { repoState, acceptOurs, acceptTheirs, abort, cont } = useConflicts();
const { i18n } = useI18n();
const { repoPath } = useRepo();

const busy = ref(false);
const editing = ref<string | null>(null);
watch(repoPath, () => { editing.value = null; });
const editorOpen = computed(() => editing.value !== null);

function closeEditor() {
  editing.value = null;
}

defineExpose({ editorOpen, closeEditor, busy });

const label = computed(() => {
  switch (repoState.value) {
    case "merging": return i18n.value.conflict.merging;
    case "rebasing": return i18n.value.conflict.rebasing;
    case "cherry-picking": return i18n.value.conflict.cherryPicking;
    case "reverting": return i18n.value.conflict.reverting;
    default: return i18n.value.conflict.unmerged;
  }
});

async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  try {
    await fn();
    emit("changed");
  } catch (e) {
    logError(`Operation failed: ${e}`);
  } finally {
    busy.value = false;
  }
}

const resolveOurs = (p: string) => run(() => acceptOurs([p]));
const resolveTheirs = (p: string) => run(() => acceptTheirs([p]));
const onAbort = () => run(abort);
const onContinue = () => run(cont);

function onSaved() {
  editing.value = null;
  emit("changed");
}
</script>

<template>
  <NoticeDialog v-if="open" :title="label" :busy="busy" @close="emit('close')">
    <p>{{ conflicted.length ? i18n.conflict.files + ': ' + conflicted.length : i18n.conflict.noConflicts }}</p>
    <ul v-if="conflicted.length" class="conflict-files">
      <li v-for="path in conflicted" :key="path" class="conflict-file">
        <span class="cf-path">{{ path }}</span>
        <div class="cf-btns">
          <button class="btn btn-primary" :disabled="busy" @click="editing = path">{{ i18n.conflict.editor }}</button>
          <button class="btn btn-secondary" :disabled="busy" @click="resolveOurs(path)">{{ i18n.conflict.useOurs }}</button>
          <button class="btn btn-secondary" :disabled="busy" @click="resolveTheirs(path)">{{ i18n.conflict.useTheirs }}</button>
        </div>
      </li>
    </ul>
    <template v-if="repoState !== 'clean'" #actions>
      <button class="btn btn-danger" :disabled="busy" @click="onAbort">{{ i18n.conflict.abort }}</button>
      <button class="btn btn-primary" :disabled="busy || conflicted.length > 0" @click="onContinue">{{ i18n.conflict.continue }}</button>
    </template>
  </NoticeDialog>
  <Teleport to="body">
    <ConflictEditorDialog
      v-if="repoPath && editing"
      :repo-path="repoPath"
      :path="editing"
      :rebasing="repoState === 'rebasing'"
      @close="closeEditor"
      @saved="onSaved"
    />
  </Teleport>
</template>

<style scoped>
.conflict-files {
  margin-top: 12px;
  list-style: none;
  padding: 0;
}
.conflict-file {
  display: grid;
  gap: 6px;
  padding: 8px 0;
  border-top: 1px solid var(--border-subtle);
}
.cf-path {
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
}
.cf-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
