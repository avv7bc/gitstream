<script setup lang="ts">
import { computed } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "./MailIcon.vue";

const { accounts, accountFilter, syncing, syncErrors, unreadBy, laneColor } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);
const shown = computed(() => accounts.value.filter((a) => !accountFilter.value || accountFilter.value.has(a.id)));
const unread = computed(() => shown.value.reduce((n, a) => n + (unreadBy.value.get(a.id) ?? 0), 0));
const busy = computed(() => shown.value.flatMap((a) => { const s = syncing.value.get(a.id); return s ? [{ id: a.id, ...s, text: s.total ? t.value.loadingProgress.replace("{name}", a.name).replace("{done}", String(s.done)).replace("{total}", String(s.total)) : t.value.loadingAccount.replace("{name}", a.name) }] : []; }));
const updated = computed(() => {
  const times = shown.value.map((a) => a.synced_at).filter((x): x is number => !!x);
  return times.length ? t.value.updatedAt.replace("{t}", new Date(Math.min(...times) * 1000).toLocaleTimeString(locale.value, { hour: "2-digit", minute: "2-digit" })) : t.value.neverUpdated;
});
const failed = computed(() => shown.value.filter((a) => syncErrors.value.has(a.id)));
</script>

<template>
  <div class="statusbar mail-statusbar">
    <span v-for="b in busy" :key="b.id" class="mail-line"><span class="mail-dot" :style="{ background: laneColor(b.id) }" /><span v-if="b.total" class="mail-progress"><i :style="{ width: `${(b.done / b.total) * 100}%` }" /></span>{{ b.text }}</span>
    <span v-if="!busy.length">{{ updated }}</span>
    <span v-for="a in failed" :key="a.id" class="mail-line"><MailIcon name="alert" :size="12" />{{ a.name }}: {{ (t.errors as Record<string, string>)[syncErrors.get(a.id)!.kind] ?? t.errors.server }}</span>
    <span>{{ t.unreadCount.replace("{n}", String(unread)) }}</span><span class="mail-grow" /><span class="mail-keys">{{ t.keys }}</span>
  </div>
</template>
