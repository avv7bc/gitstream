<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from "vue";
import { useFiles } from "@/composables/useFiles";
import { useRepo } from "@/composables/useRepo";
import { useBranches } from "@/composables/useBranches";
import { logError } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import MailIcon from "./mail/MailIcon.vue";
const { i18n } = useI18n();
const mail = useMail();
const { accounts, unreadTotal, unreadBy, wizardOpen, settingsAccount, syncing, syncErrors } = mail;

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
const { repoInfo, repoPath } = useRepo();
const { branches } = useBranches();

// Бренд и счётчики на Pull/Push — опциональные элементы: в scoped-стилях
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
  showFetchMenu.value = !showFetchMenu.value;
}

function closeFetchMenu() {
  showFetchMenu.value = false;
}

// Дропдаун Fetch лежит внутри toolbar-group-center с transform, из-за чего
// fixed-backdrop схлопывается в бокс группы и не ловит клики снаружи. Поэтому
// закрытие по клику вне и по Esc вешаем на document, пока меню открыто.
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

const showMailMenu = ref(false);
function closeMenus() {
  showRepoMenu.value = showMailMenu.value = showLocalMenu.value = showBranchMenu.value = false;
  closeFetchMenu();
}
function toggleMenu(menu: typeof showMailMenu) {
  const next = !menu.value;
  closeMenus();
  menu.value = next;
}
const toggleRepoMenu = () => toggleMenu(showRepoMenu);
const toggleMailMenu = () => toggleMenu(showMailMenu);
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
    <div class="toolbar-brand" :class="{ 'has-repo': !!(repoInfo && repoName) }" aria-hidden="true">
      <span class="toolbar-brand-mark" />
      <span class="toolbar-brand-name">GitStream</span>
      <span v-if="repoInfo && repoName" class="toolbar-brand-repo">
        <span class="toolbar-brand-repo-name">{{ repoName }}</span>
        <span class="toolbar-brand-branch">{{ repoInfo.current_branch }}</span>
      </span>
    </div>
    <div class="toolbar-group">
      <div class="menu-button-wrapper">
        <button class="toolbar-btn" :class="{ open: showRepoMenu }" :aria-expanded="showRepoMenu" aria-haspopup="menu" @click="toggleRepoMenu" :title="i18n.toolbar.menu">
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
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M3 6a2 2 0 0 1 2-2h3l2 2h3a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6z"/>
              <path d="M8 8v3M6.5 9.5L8 11l1.5-1.5"/>
            </svg>
            {{ i18n.toolbar.cloneRepository }}
          </button>
          <div class="dropdown-separator" />
          <button class="dropdown-item" @click="$emit('addGroup'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M8 3v10M3 8h10"/>
            </svg>
            {{ i18n.toolbar.addGroup }}
          </button>
          <button class="dropdown-item" @click="$emit('addRepository'); closeMenus()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M8 3v10M3 8h10"/>
            </svg>
            {{ i18n.toolbar.addRepository }}
          </button>
        </div>

        <div v-if="showRepoMenu" class="menu-backdrop" @click="closeMenus" @contextmenu.prevent="closeMenus" />
      </div>
    </div>

    <div class="toolbar-group">
      <div class="menu-button-wrapper">
        <button class="toolbar-btn email-button" aria-label="Email" :class="{ open: showMailMenu }" :aria-expanded="showMailMenu" aria-haspopup="menu" @click="toggleMailMenu" title="Email">
          <MailIcon name="mail" :size="16" />
          <span>Email</span>
          <span v-if="unreadTotal" class="mail-count accent">{{ unreadTotal }}</span>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.5"><path d="M2 3.5l3 3 3-3"/></svg>
        </button>
        <div v-if="showMailMenu" class="dropdown-menu email-menu" role="menu" aria-label="Email" @click="closeMenus">
          <template v-if="accounts.length">
            <button class="dropdown-item" role="menuitem" @click="mail.openAccount(null)">
              <MailIcon name="layers" />{{ i18n.mail.allInboxes }}
              <span v-if="unreadTotal" class="mail-count accent">{{ unreadTotal }}</span>
            </button>
            <div v-for="a in accounts" :key="a.id" class="mail-line">
              <button class="dropdown-item mail-grow" role="menuitem" @click="mail.openAccount(a.id)">
                <span class="mail-dot" :style="{ background: mail.laneColor(a.id) }" />
                <span class="mail-item-main"><span class="mail-ell">{{ a.name }}</span><span class="mail-dim mail-ell">{{ a.email }}</span></span>
                <span v-if="syncing.has(a.id)" class="mail-spin" />
                <MailIcon v-else-if="syncErrors.has(a.id)" name="alert" />
                <span v-else-if="unreadBy.get(a.id)" class="mail-count">{{ unreadBy.get(a.id) }}</span>
              </button>
              <button class="mail-btn ghost icon" role="menuitem" :title="i18n.mail.accountSettings" :aria-label="i18n.mail.accountSettings + ' ' + a.email" @click="settingsAccount = a.id"><MailIcon name="settings" /></button>
            </div>
            <div class="dropdown-separator" />
            <button class="dropdown-item" role="menuitem" @click="mail.openAccount(null); mail.composeNew()"><MailIcon name="pen" />{{ i18n.mail.newLetter }}</button>
            <button class="dropdown-item" role="menuitem" :disabled="syncing.size > 0" @click="mail.syncAll()"><MailIcon name="fetch" />{{ i18n.mail.fetchTitle }}</button>
            <div class="dropdown-separator" />
          </template>
          <button class="dropdown-item" role="menuitem" @click="wizardOpen = true"><MailIcon name="plus" />{{ i18n.mail.addAccount }}</button>
          <div v-if="mail.loadError.value" class="mail-note bad">{{ mail.loadError.value }}</div>
        </div>
        <div v-if="showMailMenu" class="menu-backdrop" @click="closeMenus" @contextmenu.prevent="closeMenus" />
      </div>
    </div>

    <div class="toolbar-group">
      <div class="menu-button-wrapper">
        <button class="toolbar-btn" :class="{ open: showLocalMenu }" :aria-expanded="showLocalMenu" aria-haspopup="menu" @click="toggleLocalMenu" :title="i18n.toolbar.local">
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
    </div>

    <div class="toolbar-group">
      <div class="menu-button-wrapper">
        <button class="toolbar-btn" :class="{ open: showBranchMenu }" :aria-expanded="showBranchMenu" aria-haspopup="menu" @click="toggleBranchMenu" :title="i18n.toolbar.branch">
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

    <div class="toolbar-spacer" />

    <div class="toolbar-group-center">
      <div class="menu-button-wrapper" ref="fetchWrapper">
        <button class="toolbar-btn-action action-green fetch-split" @click="$emit('fetch')" :title="i18n.toolbar.fetch">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
            <path d="M13 8a5 5 0 1 1-1.46-3.54"/>
            <path d="M13 2.5V5h-2.5"/>
          </svg>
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
          </button>
          <button class="dropdown-item" @click="$emit('fetchAll', false); closeFetchMenu()">
            {{ i18n.toolbar.fetchAll }}
          </button>
          <button class="dropdown-item" @click="$emit('fetchAll', true); closeFetchMenu()">
            {{ i18n.toolbar.fetchAllPrune }}
          </button>
        </div>
      </div>

      <button class="toolbar-btn-action action-green" @click="$emit('pull')" data-shortcut="Alt+PageDown">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 12l-4-4h2.5V3h3v5H12L8 12z"/>
        </svg>
        <span>{{ i18n.toolbar.pull }}</span>
        <span v-if="behind > 0" class="toolbar-count toolbar-count-behind" :title="i18n.statusBar.behind.replace('{n}', String(behind))">↓{{ behind }}</span>
      </button>
      <button class="toolbar-btn-action action-red" @click="$emit('push')" data-shortcut="Alt+PageUp">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 3l4 4H9.5v5h-3V7H4L8 3z"/>
        </svg>
        <span>{{ i18n.toolbar.push }}</span>
        <span v-if="ahead > 0" class="toolbar-count toolbar-count-ahead" :title="i18n.statusBar.ahead.replace('{n}', String(ahead))">↑{{ ahead }}</span>
      </button>
    </div>

    <div class="toolbar-spacer" />

    <div class="toolbar-group">
      <button class="toolbar-btn icon-only" @click="$emit('stats')" title="Repository Statistics">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          <rect x="2" y="10" width="3" height="4" rx="0.5"/>
          <rect x="6.5" y="6" width="3" height="8" rx="0.5"/>
          <rect x="11" y="2" width="3" height="12" rx="0.5"/>
        </svg>
      </button>
      <button class="toolbar-btn icon-only" @click="$emit('settings')" title="Settings">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
          <line x1="2" y1="4" x2="7.5" y2="4"/>
          <line x1="12.5" y1="4" x2="14" y2="4"/>
          <circle cx="10" cy="4" r="2.5" fill="currentColor" stroke="none"/>
          <line x1="2" y1="8" x2="3.5" y2="8"/>
          <line x1="8.5" y1="8" x2="14" y2="8"/>
          <circle cx="6" cy="8" r="2.5" fill="currentColor" stroke="none"/>
          <line x1="2" y1="12" x2="7.5" y2="12"/>
          <line x1="12.5" y1="12" x2="14" y2="12"/>
          <circle cx="10" cy="12" r="2.5" fill="currentColor" stroke="none"/>
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.toolbar-brand {
  display: none;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  user-select: none;
}
/* Опциональные элементы: скрыты, скины включают их сами. */
.toolbar-brand-repo,
.toolbar-count {
  display: none;
}

.toolbar {
  display: flex;
  align-items: center;
  height: var(--toolbar-height);
  padding: 0 8px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  gap: 2px;
  user-select: none;
  position: relative;
}

.toolbar-group-center {
  position: absolute;
  left: 50%;
  transform: translateX(calc(-50% - 24px));
  display: flex;
  align-items: center;
  gap: 4px;
}

.toolbar-btn-action.fetch-split {
  position: relative;
  justify-content: flex-start;
  padding-left: 6px;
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
.fetch-caret:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.08));
}

.toolbar-btn-action[data-shortcut] {
  position: relative;
}
.toolbar-btn-action[data-shortcut]::after {
  content: attr(data-shortcut);
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  background: var(--bg-tooltip, #1e1e2e);
  color: var(--text-muted, var(--text-secondary));
  font-size: 10px;
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: var(--radius);
  border: 1px solid var(--border-subtle);
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.15s;
  z-index: 200;
}
.toolbar-btn-action[data-shortcut]:hover::after {
  opacity: 1;
}

.toolbar-btn-action {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 83px;
  padding: 3px 10px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-primary, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.toolbar-btn-action:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
  border-color: var(--border-hover, var(--border));
}
.toolbar-btn-action:active:not(:disabled) {
  background: var(--bg-active);
}
.toolbar-btn-action:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

/* Pull/Fetch — зеленоватые (входящие), Push — красноватый (исходящий).
   Цвет приглушён подмешиванием базового текста, чтобы вписываться во все
   темы; полная насыщенность проявляется только на hover. */
.toolbar-btn-action.action-green {
  color: color-mix(in srgb, var(--green) 50%, var(--text-secondary));
  border-color: color-mix(in srgb, var(--green) 22%, var(--border));
}
.toolbar-btn-action.action-green:hover:not(:disabled) {
  color: color-mix(in srgb, var(--green) 75%, var(--text-primary));
  background: color-mix(in srgb, var(--green) 9%, transparent);
  border-color: color-mix(in srgb, var(--green) 45%, var(--border));
}
.toolbar-btn-action.action-red {
  color: color-mix(in srgb, var(--red) 50%, var(--text-secondary));
  border-color: color-mix(in srgb, var(--red) 22%, var(--border));
}
.toolbar-btn-action.action-red:hover:not(:disabled) {
  color: color-mix(in srgb, var(--red) 75%, var(--text-primary));
  background: color-mix(in srgb, var(--red) 9%, transparent);
  border-color: color-mix(in srgb, var(--red) 45%, var(--border));
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 2px;
}

.toolbar-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: var(--radius);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  transition: background 0.15s, color 0.15s;
}
.toolbar-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.toolbar-btn:active:not(:disabled) {
  background: var(--bg-active);
}
.toolbar-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.toolbar-btn.icon-only {
  padding: 6px;
  color: var(--text-primary);
  opacity: 0.7;
}
.toolbar-btn.icon-only:hover:not(:disabled) {
  opacity: 1;
}

.toolbar-separator {
  width: 1px;
  height: 20px;
  background: var(--border-subtle);
  margin: 0 4px;
}

.toolbar-spacer {
  flex: 1;
}

/* Menu button wrapper and dropdown */
.menu-button-wrapper {
  position: relative;
}

.menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 99;
}

.dropdown-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  min-width: 160px;
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  padding: 4px 0;
  z-index: 100;
}

.dropdown-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 12px;
  text-align: left;
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  background: none;
  border: none;
  cursor: pointer;
  transition: background 0.15s;
}

.dropdown-shortcut {
  margin-left: auto;
  padding-left: 16px;
  font-size: 11px;
  color: var(--text-muted, var(--text-secondary));
  opacity: 0.6;
  white-space: nowrap;
}

.dropdown-item:hover:not(:disabled) {
  background: var(--bg-hover);
}

.dropdown-item:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.dropdown-separator {
  height: 1px;
  background: var(--border-subtle);
  margin: 4px 0;
}
.email-menu { width: 290px; max-height: 80vh; overflow-y: auto; }
.email-menu .mail-line { padding-right: 8px; }
.toolbar .email-menu .mail-line .dropdown-item { height: auto; min-height: 42px; }
.email-menu .mail-count { margin-left: auto; }
.email-menu .mail-dim { font-size: var(--font-size-xs); }
.email-menu .mail-item-main { line-height: 1.4; }
@media (max-width: 1260px) {
  .toolbar-group-center { position: static; transform: none; }
}
@media (max-width: 800px) {
  :root[data-skin="default"] .toolbar-btn:not(.icon-only) > span { display: none; }
}
@media (max-width: 620px) {
  .toolbar-btn-action { min-width: 0; }
  .toolbar-btn-action > span:not(.fetch-caret):not(.toolbar-count) { display: none; }
}
</style>
