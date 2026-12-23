<script setup lang="ts">
import { computed } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "./MailIcon.vue";

defineProps<{ filters: boolean; canShowContext: boolean; single: boolean }>();
defineEmits<{ filters: []; close: [] }>();
const { markAllRead, selectedKey, selectedThread, settingsAccount, accounts, accountFilter, syncing, prefs, accountOf, laneColor, sync, syncAll, composeNew } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const only = computed(() => (accountFilter.value?.size === 1 ? accountOf([...accountFilter.value][0]) : undefined));
const busy = computed(() => (only.value ? syncing.value.has(only.value.id) : syncing.value.size > 0));
const fetch = () => (only.value ? sync(only.value.id) : syncAll());
</script>

<template>
  <div class="mail-toolbar">
    <button v-if="single && selectedThread" class="mail-btn ghost icon" :title="t.feed" @click="selectedKey = null"><MailIcon name="back" /></button>
    <button class="mail-btn ghost icon" :title="t.filters" :aria-label="t.filters" :aria-pressed="filters" @click="$emit('filters')"><MailIcon name="list" :size="17" /></button>
    <div class="mail-brand"><span class="mail-brand-mark" :style="{ background: only ? laneColor(only.id) : undefined }"><MailIcon :name="only ? 'mail' : 'layers'" /></span><span class="mail-item-main"><b class="mail-ell">{{ only?.name ?? t.allInboxes }}</b><span class="mail-dim mail-mono mail-ell">{{ only?.email ?? t.accountsCount.replace("{n}", String(accounts.length)) }}</span></span></div>
    <button class="mail-btn" :disabled="busy || !accounts.length" :title="t.fetchTitle" @click="fetch"><span v-if="busy" class="mail-spin" /><MailIcon v-else name="fetch" />{{ t.fetch }}</button>
    <button class="mail-btn primary" :disabled="!accounts.length" :title="`${t.newLetter} (C)`" @click="composeNew()"><MailIcon name="pen" />{{ t.write }}</button>
    <span class="mail-grow" />
    <button v-if="canShowContext && !prefs.context" class="mail-btn ghost" @click="prefs.context = true"><MailIcon name="sidebar" />{{ t.showContext }}</button>
    <button v-if="only" class="mail-btn ghost icon" :title="t.markAllRead" :aria-label="t.markAllRead" @click="markAllRead(only.id)"><MailIcon name="check" /></button>
    <button v-if="only" class="mail-btn ghost icon" :title="t.accountSettings" :aria-label="t.accountSettings" @click="settingsAccount = only.id"><MailIcon name="settings" :size="16" /></button>
    <button class="mail-btn ghost icon mail-close" :title="t.close + ' (Esc)'" :aria-label="t.close" @click="$emit('close')"><MailIcon name="x" :size="16" /></button>
  </div>
</template>
