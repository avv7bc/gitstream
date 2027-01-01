<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from "vue";
import ToolbarSettingsButton from "./ToolbarSettingsButton.vue";
import MailIcon from "./mail/MailIcon.vue";
import ToolbarRefreshIcon from "./ToolbarRefreshIcon.vue";
import { useFiles } from "@/composables/useFiles";
import { useSqlSources } from "@/composables/useSqlSources";
import { useMail } from "@/composables/useMail";
import { useSkin } from "@/composables/useSkin";
import { useRepo } from "@/composables/useRepo";
import { useBranches } from "@/composables/useBranches";
import { logError } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
const { i18n } = useI18n();
const { layout } = useSkin();

defineEmits<{
  commit: [];
  push: [];
  pull: [];
  fetch: [];
  fetchAll: [prune: boolean];
  checkout: [];
  settings: [];
  stats: [];
  addRepository: [];
  cloneRepository: [];
  addGroup: [];
  discard: [];
  merge: [];
  rebase: [];
  stash: [];
  recovery: [];
}>();

const { files, selectedFile, stageFiles, unstageFiles } = useFiles();
const { mailActive } = useMail();
const { activeSql } = useSqlSources();
const sourceWorkspace = computed(() => mailActive.value || !!activeSql.value);
const { repoInfo, repoPath } = useRepo();
const { branches } = useBranches();

// Бренд и счётчики на Pull/Push — опциональные элементы: в toolbar.css
// скрыты, скины включают их сами (см. src/styles/skins/README.md).
const repoName = computed(() => {
  const p = repoPath.value ?? repoInfo.value?.path ?? "";
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
});
const currentBranchInfo = computed(() => branches.value.find((b) => b.is_current));
const ahead = computed(() => currentBranchInfo.value?.ahead ?? 0);
const behind = computed(() => currentBranchInfo.value?.behind ?? 0);

const selectedStatus = computed(() =>
  files.value.find((f) => f.path === selectedFile.value) ?? null,
);

const canStage = computed(
  () => !!selectedStatus.value && selectedStatus.value.staged !== "staged",
);
const canUnstage = computed(
  () =>
    !!selectedStatus.value &&
    (selectedStatus.value.staged === "staged" ||
      selectedStatus.value.staged === "partial"),
);
const canDiscard = computed(() => !!selectedStatus.value);

async function doStage() {
  if (!(canStage.value && selectedFile.value)) return;
  try {
    await stageFiles([selectedFile.value]);
  } catch (e) {
    logError(String(e));
  }
}
async function doUnstage() {
  if (!(canUnstage.value && selectedFile.value)) return;
  try {
    await unstageFiles([selectedFile.value]);
  } catch (e) {
    logError(String(e));
  }
}

const showRepoMenu = ref(false);
const showLocalMenu = ref(false);
const showBranchMenu = ref(false);
const showFetchMenu = ref(false);

const fetchWrapper = ref<HTMLElement | null>(null);

function toggleFetchMenu() {
  if (sourceWorkspace.value) return;
  showFetchMenu.value = !showFetchMenu.value;
}

function closeFetchMenu() {
  showFetchMenu.value = false;
}

function onFetchDocClick(e: MouseEvent) {
  if (fetchWrapper.value && !fetchWrapper.value.contains(e.target as Node)) {
    closeFetchMenu();
  }
}
watch(showFetchMenu, (open) => {
  if (open) {
    document.addEventListener("click", onFetchDocClick);
    document.addEventListener("contextmenu", onFetchDocClick);
  } else {
    document.removeEventListener("click", onFetchDocClick);
    document.removeEventListener("contextmenu", onFetchDocClick);
  }
});
onUnmounted(() => {
  document.removeEventListener("click", onFetchDocClick);
  document.removeEventListener("contextmenu", onFetchDocClick);
});

function closeMenus() {
  showRepoMenu.value = showLocalMenu.value = showBranchMenu.value = false;
  closeFetchMenu();
}
watch(sourceWorkspace, closeMenus);

function toggleMenu(menu: typeof showRepoMenu) {
  const next = !menu.value;
  closeMenus();
  menu.value = next;
}
const toggleRepoMenu = () => toggleMenu(showRepoMenu);
const toggleLocalMenu = () => toggleMenu(showLocalMenu);
const toggleBranchMenu = () => toggleMenu(showBranchMenu);

function onMenuKey(e: KeyboardEvent) {
  if (e.key === "Escape") closeMenus();
}
document.addEventListener("keydown", onMenuKey);
onUnmounted(() => document.removeEventListener("keydown", onMenuKey));
</script>

<template>
  <div class="toolbar">
    <!-- Бренд: скрыт в Default, скины включают и оформляют его.
         .toolbar-brand-repo (имя репозитория + текущая ветка) скрыт и внутри
         бренда — скин сам решает, что показать: «GitStream» или репозиторий. -->
    <div class="toolbar-brand" :class="{ 'has-repo': !!(repoInfo && repoName), inactive: sourceWorkspace }" aria-hidden="true">
      <span class="toolbar-brand-mark" />
      <span class="toolbar-brand-name">GitStream</span>
      <span v-if="repoInfo && repoName" class="toolbar-brand-repo">
        <span class="toolbar-brand-repo-name">{{ repoName }}</span>
        <span class="toolbar-brand-branch">{{ repoInfo.current_branch }}</span>
      </span>
    </div>
    <div v-if="layout === 'gitcomet'" class="toolbar-source-switch" />
    <div class="toolbar-group git-menus">
      <div class="menu-button-wrapper">
        <button class="toolbar-btn" :disabled="sourceWorkspace" :class="{ open: showRepoMenu }" :aria-expanded="showRepoMenu" aria-haspopup="menu" @click="toggleRepoMenu" :title="i18n.toolbar.menu">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M3 5h10l-1.5-1H3V5zm0 3h10V7H3v1zm0 3h10v-1H3v1z" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <span>{{ i18n.toolbar.menu }}</span>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.5">
            <path d="M2 3.5l3 3 3-3"/>
          </svg>
        </button>

        <div v-if="showRepoMenu" class="dropdown-menu" @click.stop>
          <button class="dropdown-item" @click="$emit('cloneRepository'); closeMenus()">
            <MailIcon name="fetch" />
            {{ i18n.toolbar.cloneRepository }}
          </button>
          <div class="dropdown-separator" />
          <button class="dropdown-item" @click="$emit('addGroup'); closeMenus()">
            <MailIcon name="custom" />
            {{ i18n.toolbar.addGroup }}
          </button>
          <button class="dropdown-item" @click="$emit('addRepository'); closeMenus()">
            <MailIcon name="repo" />
            {{ i18n.toolbar.addRepository }}
          </button>
        </div>

        <div v-if="showRepoMenu" class="menu-backdrop" @click="closeMenus" @contextmenu.prevent="closeMenus" />
      </div>

      <div class="menu-button-wrapper">
        <button class="toolbar-btn" :disabled="sourceWorkspace" :class="{ open: showLocalMenu }" :aria-expanded="showLocalMenu" aria-haspopup="menu" @click="toggleLocalMenu" :title="i18n.toolbar.local">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="4" cy="4" r="1.5" fill="currentColor" stroke="none"/>
            <circle cx="4" cy="12" r="1.5" fill="currentColor" stroke="none"/>
            <circle cx="12" cy="8" r="1.5" fill="currentColor" stroke="none"/>
            <path d="M4 5.5v5M5.5 4h4.5a2 2 0 0 1 2 2v1M5.5 12h4.5a2 2 0 0 0 2-2v-1"/>
          </svg>
          <span>{{ i18n.toolbar.local }}</span>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.5">
            <path d="M2 3.5l3 3 3-3"/>
          </svg>
        </button>

        <div v-if="showLocalMenu" class="dropdown-menu" @click.stop>
          <button class="dropdown-item" @click="$emit('recovery'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <path d="M5 8H2V5m.5 2A5.5 5.5 0 1 1 4 12" />
            </svg>
            {{ i18n.recovery.title }}
          </button>
          <button class="dropdown-item" @click="$emit('commit'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="8" cy="8" r="3"/>
              <path d="M8 1v4M8 11v4M1 8h4M11 8h4"/>
            </svg>
            {{ i18n.toolbar.commit }}
            <span class="dropdown-shortcut">Ctrl+K</span>
          </button>
          <button class="dropdown-item" @click="$emit('checkout'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M4 4v8M4 8h5l3-3M12 5v3h-3"/>
            </svg>
            {{ i18n.toolbar.checkout }}
          </button>
          <div class="dropdown-separator" />
          <button class="dropdown-item" :disabled="!canStage" @click="doStage(); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M3 8l3 3 7-7"/>
            </svg>
            {{ i18n.toolbar.stage }}
            <span class="dropdown-shortcut">Ctrl+T</span>
          </button>
          <button class="dropdown-item" :disabled="!canUnstage" @click="doUnstage(); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M4 4l8 8M12 4l-8 8"/>
            </svg>
            {{ i18n.toolbar.unstage }}
            <span class="dropdown-shortcut">⇧Ctrl+T</span>
          </button>
          <button class="dropdown-item" :disabled="!canDiscard" @click="$emit('discard'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M3 5h10l-1 9H4L3 5zM6 2h4M2 5h12"/>
            </svg>
            {{ i18n.toolbar.discard }}
          </button>
        </div>

        <div v-if="showLocalMenu" class="menu-backdrop" @click="closeMenus" @contextmenu.prevent="closeMenus" />
      </div>

      <div class="menu-button-wrapper">
        <button class="toolbar-btn" :disabled="sourceWorkspace" :class="{ open: showBranchMenu }" :aria-expanded="showBranchMenu" aria-haspopup="menu" @click="toggleBranchMenu" :title="i18n.toolbar.branch">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="4" cy="3" r="1.5" fill="currentColor" stroke="none"/>
            <circle cx="4" cy="13" r="1.5" fill="currentColor" stroke="none"/>
            <circle cx="12" cy="3" r="1.5" fill="currentColor" stroke="none"/>
            <path d="M4 4.5v7M4 4.5C4 7 12 7 12 4.5"/>
          </svg>
          <span>{{ i18n.toolbar.branch }}</span>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.5">
            <path d="M2 3.5l3 3 3-3"/>
          </svg>
        </button>

        <div v-if="showBranchMenu" class="dropdown-menu" @click.stop>
          <button class="dropdown-item" disabled @click="$emit('merge'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="4" cy="4" r="1.5"/>
              <circle cx="12" cy="4" r="1.5"/>
              <circle cx="8" cy="12" r="1.5"/>
              <path d="M4 5.5v2c0 2 4 3 4 3M12 5.5v2c0 2-4 3-4 3"/>
            </svg>
            {{ i18n.toolbar.merge }}
            <span class="dropdown-shortcut">Ctrl+M</span>
          </button>
          <button class="dropdown-item" disabled @click="$emit('rebase'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="4" cy="3" r="1.5" fill="currentColor" stroke="none"/>
              <circle cx="4" cy="8" r="1.5" fill="currentColor" stroke="none"/>
              <circle cx="4" cy="13" r="1.5" fill="currentColor" stroke="none"/>
              <path d="M6 3h4M6 8h4M6 13h4" stroke="currentColor"/>
              <path d="M10 3l2 2-2 2"/>
            </svg>
            {{ i18n.toolbar.rebase }}
            <span class="dropdown-shortcut">Ctrl+D</span>
          </button>
          <div class="dropdown-separator" />
          <button class="dropdown-item" @click="$emit('stash'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2">
              <rect x="3" y="2" width="10" height="3" rx="1"/>
              <rect x="3" y="6.5" width="10" height="3" rx="1"/>
              <rect x="3" y="11" width="10" height="3" rx="1"/>
            </svg>
            {{ i18n.toolbar.stash }}
          </button>
        </div>

        <div v-if="showBranchMenu" class="menu-backdrop" @click="closeMenus" @contextmenu.prevent="closeMenus" />
      </div>
    </div>

    <div class="toolbar-spacer toolbar-search" />

    <div class="toolbar-group git-actions">
      <div class="menu-button-wrapper" ref="fetchWrapper">
        <button class="toolbar-btn-action action-green fetch-split" :disabled="sourceWorkspace" @click="$emit('fetch')"
          :title="i18n.toolbar.fetch" :aria-label="i18n.toolbar.fetch" data-shortcut="F5" aria-keyshortcuts="F5">
          <ToolbarRefreshIcon />
          <span>{{ i18n.toolbar.fetch }}</span>
          <span class="fetch-caret" :class="{ open: showFetchMenu }" @click.stop="toggleFetchMenu">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.6">
              <path d="M2 3.5l3 3 3-3"/>
            </svg>
          </span>
        </button>

        <div v-if="showFetchMenu" class="dropdown-menu" @click.stop>
          <button class="dropdown-item" @click="$emit('fetch'); closeFetchMenu()">
            {{ i18n.toolbar.fetch }}
            <span class="dropdown-shortcut">F5</span>
          </button>
          <button class="dropdown-item" @click="$emit('fetchAll', false); closeFetchMenu()">
            {{ i18n.toolbar.fetchAll }}
          </button>
          <button class="dropdown-item" @click="$emit('fetchAll', true); closeFetchMenu()">
            {{ i18n.toolbar.fetchAllPrune }}
          </button>
        </div>
      </div>

      <button class="toolbar-btn-action action-green" :disabled="sourceWorkspace" :title="i18n.toolbar.pull" :aria-label="i18n.toolbar.pull" @click="$emit('pull')" data-shortcut="Alt+PageDown" aria-keyshortcuts="Alt+PageDown">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 12l-4-4h2.5V3h3v5H12L8 12z"/>
        </svg>
        <span>{{ i18n.toolbar.pull }}</span>
        <span v-if="behind > 0" class="toolbar-count toolbar-count-behind" :title="i18n.statusBar.behind.replace('{n}', String(behind))">↓{{ behind }}</span>
      </button>
      <button class="toolbar-btn-action action-red" :disabled="sourceWorkspace" :title="i18n.toolbar.push" :aria-label="i18n.toolbar.push" @click="$emit('push')" data-shortcut="Alt+PageUp" aria-keyshortcuts="Alt+PageUp">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 3l4 4H9.5v5h-3V7H4L8 3z"/>
        </svg>
        <span>{{ i18n.toolbar.push }}</span>
        <span v-if="ahead > 0" class="toolbar-count toolbar-count-ahead" :title="i18n.statusBar.ahead.replace('{n}', String(ahead))">↑{{ ahead }}</span>
      </button>
      <button class="toolbar-btn icon-only" :disabled="sourceWorkspace" @click="$emit('stats')" title="Repository Statistics">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          <rect x="2" y="10" width="3" height="4" rx="0.5"/>
          <rect x="6.5" y="6" width="3" height="8" rx="0.5"/>
          <rect x="11" y="2" width="3" height="12" rx="0.5"/>
        </svg>
      </button>
    </div>

    <div class="toolbar-separator" />
    <slot />
    <div class="toolbar-spacer" />
    <ToolbarSettingsButton @click="$emit('settings')" />
  </div>
</template>

<style scoped>
.toolbar-btn-action.fetch-split {
  position: relative;
  justify-content: flex-start;
  padding-left: 6px;
  padding-right: 22px;
}
.fetch-caret {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: var(--radius);
}
.fetch-split:disabled .fetch-caret { pointer-events: none; }
.fetch-caret:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.08));
}
</style>
