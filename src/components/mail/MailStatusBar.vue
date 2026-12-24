<script setup lang="ts">
import { computed } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "./MailIcon.vue";

const { nextSend, seconds, cancelSend, compose, notice, selectedAccounts: shown, syncing, syncErrors, unreadBy, laneColor, lastMove, undoMove } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);
const undoLabel = computed(() => lastMove.value?.copies[0].role === "trash" ? t.value.undoTrash : t.value.undoMove);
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
    <span>{{ t.unreadCount.replace("{n}", String(unread)) }}</span>
    <span class="mail-grow" />
    <button v-if="lastMove" class="mail-undo" v-tooltip="undoLabel + ' · ' + (lastMove.subject || t.noSubject)" @click="undoMove">
      <MailIcon name="back" :size="13" />{{ undoLabel }}
    </button>
    <button v-if="nextSend && compose?.place !== 'panel'" class="mail-undo send-undo" v-tooltip="(compose ? t.work.pause : t.work.cancelEdit) + ' · ' + nextSend.subject" @click="cancelSend(nextSend)">
      <MailIcon name="back" :size="13" />{{ t.work.cancelSend }} · {{ seconds <= 10 ? seconds : new Date(nextSend.due).toLocaleString(locale) }}
    </button>
    <span v-else-if="notice" class="mail-ell" role="status">{{ notice }}</span>
    <span v-else-if="!lastMove" class="mail-keys">{{ t.keys }}</span>
  </div>
</template>
