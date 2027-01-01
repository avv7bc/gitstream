<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import { useLog } from "@/composables/useLog";
import { useMail } from "@/composables/useMail";
import { closeLog, logOpen } from "@/composables/useProgress";
import { useRepo } from "@/composables/useRepo";
import { useSqlSources } from "@/composables/useSqlSources";
import CommandPalette from "@/skins/focus/CommandPalette.vue";
import FxIcon from "@/skins/focus/FxIcon.vue";
import { useFocusI18n } from "@/skins/focus/i18n";
import type { LayoutAction } from "./index";
import { usePanelResize } from "./usePanelResize";

const emit = defineEmits<{ action: [action: LayoutAction] }>();
const { i18n } = useI18n();
const t = computed(() => i18n.value.gitcomet);
const commands = useFocusI18n();
const { selectedFile } = useFiles();
const { selectedCommit, clearSearch } = useLog();
const { repoPath } = useRepo();
const { mailActive } = useMail();
const { activeSql } = useSqlSources();
const sourceWorkspace = computed(() => mailActive.value || !!activeSql.value);
const palette = ref<InstanceType<typeof CommandPalette> | null>(null);
const paletteOpen = ref(false);

const sizes = usePanelResize("gitstream-layout-gitcomet", {
  sidebar: { initial: 228, min: 160, axis: "x" },
  inspector: { initial: 304, min: 230, axis: "x", invert: true },
  details: { initial: 195, min: 80, axis: "y" },
  diff: { initial: 320, min: 110, axis: "y", invert: true },
  hideSidebar: { initial: 0, min: 0, axis: "x" },
  hideInspector: { initial: 0, min: 0, axis: "x" },
});
const section = ref<"branches" | "files">("branches");
const sourcesOpen = ref(sourceWorkspace.value);
const sourcesPane = ref<HTMLElement | null>(null);
const showSources = computed(() => sourcesOpen.value || !repoPath.value || sourceWorkspace.value);
const showFiles = computed(() => !showSources.value && section.value === "files"
  && (!selectedCommit.value || selectedCommit.value === "__worktree__"));

function openFiles() {
  sourcesOpen.value = false;
  clearSearch();
  selectedCommit.value = "__worktree__";
  section.value = "files";
}

const sidebar = computed(() => !sizes.values.hideSidebar || !repoPath.value || sourceWorkspace.value);
const inspector = computed(() => !sizes.values.hideInspector);
watch(repoPath, () => { section.value = "branches"; });
watch(sourceWorkspace, active => { if (active) sourcesOpen.value = true; });

async function toggleSources() {
  if (repoPath.value && !sourceWorkspace.value && sidebar.value && sourcesOpen.value) {
    sourcesOpen.value = false;
    return;
  }
  sourcesOpen.value = true;
  if (!sidebar.value) toggle("hideSidebar");
  await nextTick();
  sourcesPane.value?.focus();
}

function toggle(panel: "hideSidebar" | "hideInspector") {
  sizes.values[panel] = sizes.values[panel] ? 0 : 1;
  sizes.save();
}

function revealInspector() {
  if (!inspector.value) toggle("hideInspector");
}
defineExpose({ revealInspector });

const modes = ["history", "split", "diff"] as const;
type Mode = typeof modes[number];
const chosenMode = ref<Mode | null>(null);
const mode = computed(() => {
  if (!repoPath.value) return "history";
  return chosenMode.value ?? (selectedFile.value || logOpen.value ? "split" : "history");
});

function revealDiff() {
  if (chosenMode.value === "history") chosenMode.value = "split";
}

function selectMode(value: Mode) {
  chosenMode.value = value;
  if (value === "history") closeLog();
}

watch(logOpen, open => { if (open) revealDiff(); });

function onFileClick(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest(".staging-file, .file-item")) {
    closeLog();
    revealDiff();
  }
}

function onKeydown(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented || event.isComposing
      || paletteOpen.value || document.querySelector(".modal-overlay, .fc-overlay, .ctx-menu, .dropdown-menu")) return;
  const { code, shiftKey, altKey } = event;
  if (code === "Comma" && !shiftKey && !altKey) {
    emit("action", "settings");
  } else if (sourceWorkspace.value) {
    return;
  } else if (code === "KeyB" && repoPath.value && !(altKey && shiftKey)) {
    if (!event.repeat) toggle(altKey || shiftKey ? "hideInspector" : "hideSidebar");
  } else if (code === "Enter" && altKey && !shiftKey && repoPath.value) {
    emit("action", "commit-dialog");
  } else if (code === "KeyP" && shiftKey && !altKey) {
    palette.value?.openPalette();
  } else {
    return;
  }
  event.preventDefault();
}
onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div class="gc-layout" @click.capture="onFileClick">
    <aside v-show="sidebar" class="gc-sidebar" :style="{ width: sizes.px('sidebar') }">
      <div v-if="repoPath && !sourceWorkspace" class="gc-switch">
        <button type="button" :aria-pressed="!showSources && !showFiles" @click="section = 'branches'; sourcesOpen = false">
          <FxIcon name="branch" :size="14" />{{ commands.rail.branches }}
        </button>
        <button v-if="!$slots.workspace" type="button" :aria-pressed="showFiles" @click="openFiles">
          <FxIcon name="file" :size="14" />{{ t.files }}
        </button>
      </div>
      <div v-show="showSources" id="gc-sources" ref="sourcesPane" class="gc-pane gc-source-list"
        role="region" :aria-label="i18n.repos.title" tabindex="-1"><slot name="repos" /></div>
      <div v-show="(!showSources && (!showFiles || $slots.workspace)) || sourceWorkspace" class="gc-pane"><slot name="branches" /></div>
      <div v-if="showFiles && $slots.staging && !$slots.workspace" class="gc-pane"><slot name="files" /></div>
      <slot name="update" />
    </aside>
    <div v-show="sidebar" class="resize-handle-v" @mousedown="sizes.start($event, 'sidebar')" />

    <main v-if="$slots.workspace" class="gc-pane"><slot name="workspace" /></main>
    <template v-else>
      <main class="gc-pane">
        <div v-show="mode !== 'diff'" class="gc-pane"><slot name="graph" /></div>
        <div v-show="mode === 'split'" class="resize-handle-h" @mousedown="sizes.start($event, 'diff')" />
        <div v-show="mode !== 'history'" class="gc-pane" :class="{ 'gc-split': mode === 'split' }"
          :style="mode === 'split' ? sizes.flexBox('diff') : {}">
          <slot name="diff" />
        </div>
      </main>
      <div v-show="inspector" class="resize-handle-v" @mousedown="sizes.start($event, 'inspector')" />
      <aside v-show="inspector" class="gc-inspector" :style="{ width: sizes.px('inspector') }">
        <slot v-if="$slots.staging" name="staging" />
        <template v-else>
          <div class="gc-pane gc-details" :style="sizes.flexBox('details')"><slot name="details" /></div>
          <div class="resize-handle-h" @mousedown="sizes.start($event, 'details')" />
          <div class="gc-pane"><slot name="files" /></div>
        </template>
      </aside>
    </template>

    <CommandPalette v-if="!sourceWorkspace" ref="palette" v-model:open="paletteOpen"
      @action="emit('action', $event)" @file-selected="revealDiff" />

    <Teleport defer to=".toolbar-source-switch">
      <button type="button" class="toolbar-btn gc-sources" aria-controls="gc-sources"
        :aria-expanded="sidebar && showSources" @click="toggleSources">
        <FxIcon name="repo" :size="15" />{{ i18n.repos.title }}
      </button>
    </Teleport>

    <Teleport defer to=".toolbar-search">
      <div v-if="!sourceWorkspace" class="gc-tools">
        <button type="button" :title="t.sidebar + ' (Ctrl+B)'" :aria-label="t.sidebar"
          :aria-pressed="sidebar" :disabled="!repoPath" @click="toggle('hideSidebar')">
          <FxIcon name="sidebar" />
        </button>
        <div v-if="!$slots.workspace" class="gc-switch gc-modes">
          <button v-for="name in modes" :key="name" type="button" :title="t[name]" :aria-label="t[name]"
            :data-mode="name" :aria-pressed="mode === name" :disabled="!repoPath"
            @click="selectMode(name)">
            <FxIcon :name="name === 'history' ? 'commit' : name === 'split' ? 'layers' : 'file'" :size="14" />
            <span>{{ t[name] }}</span>
          </button>
        </div>
        <button v-if="!$slots.workspace" type="button" class="gc-right-toggle" :title="t.details + ' (Ctrl+Shift+B)'"
          :aria-label="t.details" :aria-pressed="inspector" @click="toggle('hideInspector')">
          <FxIcon name="sidebar" />
        </button>
        <button type="button" :title="commands.rail.palette + ' (Ctrl+P)'" :aria-label="commands.rail.palette"
          aria-haspopup="dialog" @click="palette?.openPalette()"><FxIcon name="search" /></button>
      </div>
    </Teleport>
  </div>
</template>
