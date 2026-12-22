<script setup lang="ts">
import { computed } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "./MailIcon.vue";

defineEmits<{ settings: [] }>();
const { accounts, accountFilter, syncing, prefs, accountOf, laneColor, sync, syncAll, composeNew } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const only = computed(() => (accountFilter.value?.size === 1 ? accountOf([...accountFilter.value][0]) : undefined));
const busy = computed(() => (only.value ? syncing.value.has(only.value.id) : syncing.value.size > 0));
const fetch = () => (only.value ? sync(only.value.id) : syncAll());
</script>

<template>
  <div class="mail-toolbar">
    <div class="mail-brand"><span class="mail-brand-mark" :style="{ background: only ? laneColor(only.id) : undefined }"><MailIcon :name="only ? 'mail' : 'layers'" /></span><span class="mail-item-main"><b class="mail-ell">{{ only?.name ?? t.allInboxes }}</b><span class="mail-dim mail-mono mail-ell">{{ only?.email ?? t.accountsCount.replace("{n}", String(accounts.length)) }}</span></span></div>
    <button class="mail-btn" :disabled="busy || !accounts.length" :title="t.fetchTitle" @click="fetch"><span v-if="busy" class="mail-spin" /><MailIcon v-else name="fetch" />{{ t.fetch }}</button>
    <button class="mail-btn primary" :disabled="!accounts.length" :title="`${t.newLetter} (C)`" @click="composeNew()"><MailIcon name="pen" />{{ t.write }}</button>
    <span class="mail-grow" />
    <button v-if="!prefs.context" class="mail-btn ghost" @click="prefs.context = true"><MailIcon name="sidebar" />{{ t.showContext }}</button>
    <button class="mail-btn ghost" @click="$emit('settings')">{{ i18n.settings.title }}</button>
  </div>
</template>
