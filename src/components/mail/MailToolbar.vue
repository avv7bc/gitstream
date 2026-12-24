<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import ToolbarRefreshIcon from "../ToolbarRefreshIcon.vue";
import MailIcon from "./MailIcon.vue";

defineProps<{ canShowContext: boolean }>();
const {
  openAccount, mailActive, markAllRead, settingsAccount, accounts, accountFilter, prefs, laneColor, composeNew,
  accountOf, syncingSelection: busy, syncSelection,
} = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const only = computed(() => (accountFilter.value?.size === 1 ? accountOf([...accountFilter.value][0]) : undefined));
const multiple = computed(() => (accountFilter.value?.size ?? 0) > 1);
const disabled = computed(() => !mailActive.value || !accounts.value.length);
const accountName = computed(() => {
  if (!accounts.value.length) return t.value.title;
  return only.value?.name ?? (multiple.value ? t.value.filterAccounts : t.value.allInboxes);
});
const accountDetail = computed(() => only.value?.email ?? t.value.accountsCount.replace("{n}", String(accountFilter.value?.size ?? accounts.value.length)));

const accountMenuOpen = ref(false);
const trigger = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);
watch(disabled, value => { if (value) accountMenuOpen.value = false; });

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
  <div class="toolbar-group mail-toolbar">
    <div class="menu-button-wrapper">
      <button ref="trigger" class="toolbar-btn mail-brand" :class="{ open: accountMenuOpen }"
        v-tooltip="t.chooseAccount + ' · ' + accountName + ' · ' + accountDetail" :aria-label="t.filterAccounts + ' · ' + accountName"
        :aria-expanded="accountMenuOpen" aria-haspopup="menu" :disabled="disabled"
        @click="showMenu" @keydown.down.prevent.stop="showMenu" @keydown.up.prevent.stop="showMenu">
        <MailIcon :name="only ? 'mail' : 'layers'" :size="16" />
        <span class="mail-ell">{{ accountName }}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style="opacity:0.5">
          <path d="M2 3.5l3 3 3-3"/>
        </svg>
      </button>
      <template v-if="accountMenuOpen">
        <div ref="menu" class="dropdown-menu" role="menu" :aria-label="t.filterAccounts" @keydown.stop="onMenuKey">
          <button class="dropdown-item" role="menuitemradio" tabindex="-1" v-tooltip="t.allInboxes" :aria-checked="!accountFilter" @click="selectAccount(null)">
            <MailIcon name="layers" />{{ t.allInboxes }}<MailIcon v-if="!accountFilter" name="check" />
          </button>
          <div class="dropdown-separator" role="separator" />
          <button v-for="a in accounts" :key="a.id" class="dropdown-item" role="menuitemradio" tabindex="-1"
            v-tooltip="a.email" :aria-checked="only?.id === a.id" @click="selectAccount(a.id)">
            <MailIcon name="mail" :style="{ color: laneColor(a.id) }" />
            <span class="mail-ell">{{ a.name }}</span><MailIcon v-if="only?.id === a.id" name="check" />
          </button>
        </div>
        <div class="menu-backdrop" @click="closeMenu" @contextmenu.prevent="closeMenu" />
      </template>
    </div>
    <button class="toolbar-btn-action action-green" :disabled="disabled || busy" :aria-busy="busy"
      v-tooltip="busy ? t.fetching : t.fetchTitle + ' (F5, Alt+PageDown)'" :aria-label="t.fetchTitle" aria-keyshortcuts="F5 Alt+PageDown" @click="syncSelection">
      <ToolbarRefreshIcon :class="{ 'mail-fetching': busy }" /><span>{{ t.fetch }}</span>
    </button>
    <button class="toolbar-btn-action action-red" :disabled="disabled" v-tooltip="t.newLetter + ' (C, Alt+PageUp)'" :aria-label="t.write"
      aria-keyshortcuts="Alt+PageUp C" @click="composeNew()">
      <MailIcon name="pen" :size="15" /><span>{{ t.write }}</span>
    </button>
    <button class="toolbar-btn icon-only" :disabled="disabled || !canShowContext"
      :aria-pressed="canShowContext && prefs.context" v-tooltip="canShowContext && prefs.context ? t.hideContext : t.showContext"
      :aria-label="t.context" @click="prefs.context = !prefs.context">
      <MailIcon name="sidebar" :size="16" />
    </button>
    <button class="toolbar-btn icon-only" :disabled="disabled || !only" v-tooltip="t.markAllRead" :aria-label="t.markAllRead" @click="only && markAllRead(only.id)">
      <MailIcon name="check" :size="16" />
    </button>
    <button class="toolbar-btn icon-only" :disabled="disabled || !only" v-tooltip="t.accountSettingsTitle" :aria-label="t.accountSettings" @click="only && (settingsAccount = only.id)">
      <MailIcon name="user" :size="16" />
    </button>
  </div>
</template>

<style scoped>
.mail-brand { width: 156px; text-align: left; }
.mail-brand .mail-ell { flex: 1; }
.dropdown-menu { width: max-content; max-width: min(320px, 70vw); max-height: 70vh; overflow: auto; }
.dropdown-item[aria-checked="true"] > .mi:last-child { margin-left: auto; }
.dropdown-item:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
@media (prefers-reduced-motion: no-preference) {
  .mail-fetching { animation: mail-rot 0.8s linear infinite; }
}
</style>
