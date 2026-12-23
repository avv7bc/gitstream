<script setup lang="ts">
import { computed } from "vue";
import { useRepo } from "@/composables/useRepo";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "./MailIcon.vue";

defineProps<{ canShowContext: boolean; single: boolean }>();
defineEmits<{ settings: [] }>();
const { repoPath } = useRepo();
const { openAccount, mailActive, markAllRead, selectedKey, selectedThread, settingsAccount, accounts, accountFilter, syncing, prefs, accountOf, laneColor, sync, syncAll, composeNew } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const only = computed(() => (accountFilter.value?.size === 1 ? accountOf([...accountFilter.value][0]) : undefined));
const multiple = computed(() => (accountFilter.value?.size ?? 0) > 1);
const busy = computed(() => (only.value ? syncing.value.has(only.value.id) : syncing.value.size > 0));
const fetch = () => (only.value ? sync(only.value.id) : syncAll());
</script>

<template>
  <div class="mail-toolbar">
    <button v-if="!repoPath" class="mail-btn ghost" @click="mailActive = false"><MailIcon name="back" />Git</button>
    <button v-if="single && selectedThread" class="mail-btn ghost icon" :title="t.feed" :aria-label="t.feed" @click="selectedKey = null"><MailIcon name="back" /></button>
    <div class="mail-brand">
      <span class="mail-brand-mark" :style="{ background: only ? laneColor(only.id) : undefined }"><MailIcon :name="only ? 'mail' : 'layers'" /></span>
      <span class="mail-item-main">
        <b class="mail-ell">{{ only?.name ?? (multiple ? t.filterAccounts : t.allInboxes) }}</b>
        <span class="mail-dim mail-mono mail-ell">{{ only?.email ?? t.accountsCount.replace("{n}", String(accountFilter?.size ?? accounts.length)) }}</span>
      </span>
      <MailIcon v-if="accounts.length" name="down" :size="12" />
      <select v-if="accounts.length" :aria-label="t.filterAccounts" :value="multiple ? 'partial' : only?.id ?? ''"
        @change="openAccount(($event.target as HTMLSelectElement).value || null)">
        <option v-if="multiple" disabled value="partial">{{ t.accountsCount.replace("{n}", String(accountFilter?.size)) }}</option>
        <option value="">{{ t.allInboxes }}</option>
        <option v-for="a in accounts" :key="a.id" :value="a.id">{{ a.name }}</option>
      </select>
    </div>
    <button class="mail-btn" :disabled="busy || !accounts.length" :title="t.fetchTitle" @click="fetch"><span v-if="busy" class="mail-spin" /><MailIcon v-else name="fetch" />{{ t.fetch }}</button>
    <button class="mail-btn primary" :disabled="!accounts.length" :title="`${t.newLetter} (C)`" @click="composeNew()"><MailIcon name="pen" />{{ t.write }}</button>
    <span class="mail-grow" />
    <button v-if="canShowContext && !prefs.context" class="mail-btn ghost" @click="prefs.context = true"><MailIcon name="sidebar" />{{ t.showContext }}</button>
    <button v-if="only" class="mail-btn ghost icon" :title="t.markAllRead" :aria-label="t.markAllRead" @click="markAllRead(only.id)"><MailIcon name="check" /></button>
    <button v-if="only" class="mail-btn ghost" :title="t.accountSettings" :aria-label="t.accountSettings" @click="settingsAccount = only.id"><MailIcon name="user" :size="15" /><span>{{ t.accountSettings }}</span></button>
    <button class="mail-btn ghost icon" :title="i18n.settings.title" :aria-label="i18n.settings.title" @click="$emit('settings')"><MailIcon name="settings" :size="16" /></button>
  </div>
</template>

<style scoped>
.mail-brand { position: relative; }
.mail-brand:focus-within { outline: 1px solid var(--accent); }
.mail-brand select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
</style>
