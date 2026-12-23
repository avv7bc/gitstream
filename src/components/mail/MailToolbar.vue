<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useRepo } from "@/composables/useRepo";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { useSkin } from "@/composables/useSkin";
import ToolbarSettingsButton from "../ToolbarSettingsButton.vue";
import ToolbarRefreshIcon from "../ToolbarRefreshIcon.vue";
import MailIcon from "./MailIcon.vue";

defineProps<{ canShowContext: boolean; single: boolean }>();
defineEmits<{ settings: [] }>();
const { skin } = useSkin();
const { repoPath } = useRepo();
const { openAccount, mailActive, markAllRead, selectedKey, selectedThread, settingsAccount, accounts, accountFilter, syncing, prefs, accountOf, laneColor, sync, syncAll, composeNew } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const only = computed(() => (accountFilter.value?.size === 1 ? accountOf([...accountFilter.value][0]) : undefined));
const multiple = computed(() => (accountFilter.value?.size ?? 0) > 1);
const busy = computed(() => (only.value ? syncing.value.has(only.value.id) : syncing.value.size > 0));
const fetch = () => (only.value ? sync(only.value.id) : syncAll());
const accountName = computed(() => only.value?.name ?? (multiple.value ? t.value.filterAccounts : t.value.allInboxes));
const accountDetail = computed(() => only.value?.email ?? t.value.accountsCount.replace("{n}", String(accountFilter.value?.size ?? accounts.value.length)));

const accountMenuOpen = ref(false);
const trigger = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);
async function showMenu() {
  accountMenuOpen.value = true;
  await nextTick();
  const active = menu.value?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
  (active ?? menu.value?.querySelector("button"))?.focus();
}
function closeMenu() {
  accountMenuOpen.value = false;
  trigger.value?.focus();
}
function selectAccount(id: string | null) {
  closeMenu();
  if (multiple.value || id !== (only.value?.id ?? null)) openAccount(id);
}
function onMenuKey(e: KeyboardEvent) {
  if (e.key === "Escape" || e.key === "Tab") return closeMenu();
  const items = Array.from(menu.value?.querySelectorAll("button") ?? []);
  if (!items.length) return;
  const i = items.findIndex(item => item === document.activeElement);
  const next: Record<string, number> = {
    ArrowDown: (i + 1) % items.length, ArrowUp: (i + items.length - 1) % items.length,
    Home: 0, End: items.length - 1,
  };
  if (typeof next[e.key] === "number") {
    e.preventDefault();
    items[next[e.key]].focus();
  }
}
defineExpose({ accountMenuOpen, closeMenu });
</script>

<template>
  <div class="toolbar mail-toolbar">
    <div v-if="skin === 'fjord'" class="toolbar-brand" aria-hidden="true">
      <span class="toolbar-brand-mark" />
      <span class="toolbar-brand-name">GitStream</span>
    </div>
    <div class="toolbar-group">
      <button v-if="!repoPath" class="toolbar-btn" title="Git" aria-label="Git" @click="mailActive = false">
        <MailIcon name="back" :size="16" /><span>Git</span>
      </button>
      <button v-if="single && selectedThread" class="toolbar-btn icon-only" :title="t.feed" :aria-label="t.feed" @click="selectedKey = null">
        <MailIcon name="back" :size="16" />
      </button>
      <div class="menu-button-wrapper">
        <button ref="trigger" class="mail-brand" :class="[skin === 'graphite' ? 'toolbar-brand' : 'toolbar-btn', { open: accountMenuOpen }]"
          :title="accountName + ' · ' + accountDetail" :aria-label="t.filterAccounts + ' · ' + accountName"
          :aria-expanded="accountMenuOpen" aria-haspopup="menu" :disabled="!accounts.length"
          @click="showMenu" @keydown.down.prevent.stop="showMenu" @keydown.up.prevent.stop="showMenu">
          <template v-if="skin === 'graphite'">
            <span class="toolbar-brand-mark" :style="{ background: only ? laneColor(only.id) : undefined }">
              <MailIcon :name="only ? 'mail' : 'layers'" />
            </span>
            <span class="toolbar-brand-repo">
              <span class="toolbar-brand-repo-name">{{ accountName }}</span>
              <span class="toolbar-brand-branch">{{ accountDetail }}</span>
            </span>
          </template>
          <template v-else>
            <MailIcon :name="only ? 'mail' : 'layers'" :size="16" />
            <span class="mail-ell">{{ accountName }}</span>
          </template>
          <svg v-if="accounts.length" width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.5">
            <path d="M2 3.5l3 3 3-3"/>
          </svg>
        </button>
        <template v-if="accountMenuOpen">
          <div ref="menu" class="dropdown-menu" role="menu" :aria-label="t.filterAccounts" @keydown.stop="onMenuKey">
            <button class="dropdown-item" role="menuitemradio" tabindex="-1" :aria-checked="!accountFilter" @click="selectAccount(null)">
              <MailIcon name="layers" />{{ t.allInboxes }}<MailIcon v-if="!accountFilter" name="check" />
            </button>
            <div class="dropdown-separator" role="separator" />
            <button v-for="a in accounts" :key="a.id" class="dropdown-item" role="menuitemradio" tabindex="-1"
              :title="a.email" :aria-checked="only?.id === a.id" @click="selectAccount(a.id)">
              <MailIcon name="mail" :style="{ color: laneColor(a.id) }" />
              <span class="mail-ell">{{ a.name }}</span><MailIcon v-if="only?.id === a.id" name="check" />
            </button>
          </div>
          <div class="menu-backdrop" @click="closeMenu" @contextmenu.prevent="closeMenu" />
        </template>
      </div>
    </div>

    <div class="toolbar-spacer" />
    <div class="toolbar-group-center">
      <button class="toolbar-btn-action action-green" :disabled="busy || !accounts.length" :aria-busy="busy"
        :title="t.fetchTitle" :aria-label="t.fetchTitle" @click="fetch">
        <ToolbarRefreshIcon :class="{ 'mail-fetching': busy }" /><span>{{ t.fetch }}</span>
      </button>
      <button class="toolbar-btn-action action-red" :disabled="!accounts.length" :title="t.newLetter" :aria-label="t.write"
        data-shortcut="C" @click="composeNew()">
        <MailIcon name="pen" :size="15" /><span>{{ t.write }}</span>
      </button>
    </div>
    <div class="toolbar-spacer" />

    <div class="toolbar-group">
      <button v-if="canShowContext && !prefs.context" class="toolbar-btn icon-only"
        :title="t.showContext" :aria-label="t.showContext" @click="prefs.context = true">
        <MailIcon name="sidebar" :size="16" />
      </button>
      <button v-if="only" class="toolbar-btn icon-only" :title="t.markAllRead" :aria-label="t.markAllRead" @click="markAllRead(only.id)">
        <MailIcon name="check" :size="16" />
      </button>
      <button v-if="only" class="toolbar-btn icon-only" :title="t.accountSettings" :aria-label="t.accountSettings" @click="settingsAccount = only.id">
        <MailIcon name="user" :size="16" />
      </button>
      <ToolbarSettingsButton @click="$emit('settings')" />
    </div>
  </div>
</template>

<style scoped>
.mail-brand { min-width: 0; text-align: left; }
.mail-brand .mail-ell { max-width: min(22vw, 220px); }
.dropdown-menu { width: max-content; max-width: min(320px, 70vw); max-height: 70vh; overflow: auto; }
.dropdown-item[aria-checked="true"] > .mi:last-child { margin-left: auto; }
.dropdown-item:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
@media (prefers-reduced-motion: no-preference) {
  .mail-fetching { animation: mail-rot 0.8s linear infinite; }
}
</style>
