<script setup lang="ts">
// Правая колонка: кто написал и какие ещё письма пришли от этого человека.
import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import { buildThreads, shortDate } from "@/utils/mailThreads";
import MailAvatar from "./MailAvatar.vue";
import MailIcon from "./MailIcon.vue";

const { selectedThread, messages, prefs, isMine, laneColor, openMessage } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);

const person = computed(() => {
  const l = selectedThread.value?.messages ?? [];
  return [...l].reverse().find((m) => !isMine(m))?.from ?? l[0]?.to[0] ?? null;
});
const others = computed(() => {
  const e = person.value?.email.toLowerCase();
  if (!e) return [];
  return buildThreads(messages.value, (m) => m.from.email.toLowerCase() === e && m.role !== "spam" && m.role !== "trash")
    .filter((x) => !x.messages.some((m) => selectedThread.value!.messages.includes(m))).slice(0, 5);
});

</script>

<template>
  <div class="mail-panel mail-context">
    <div class="panel-title-bar"><span class="panel-title mail-grow">{{ t.context }}</span><button class="toolbar-btn icon-only small" v-tooltip="t.hideContext" :aria-label="t.hideContext" @click="prefs.context = false"><MailIcon name="right" /></button></div>
    <div v-if="!person" class="mail-empty"><span>{{ t.contextEmpty }}</span></div>
    <div v-else class="mail-scroll mail-context-body">
      <div class="mail-line mail-person"><MailAvatar :person="person" :size="28" /><div class="mail-item-main"><b class="mail-ell">{{ person.name || person.email }}</b><div v-if="person.name" class="mail-dim mail-ell" :title="person.email">{{ person.email }}</div></div></div>
      <h3>{{ t.otherLetters }}</h3>
      <button v-for="x in others" :key="x.key" class="mail-row flush" v-tooltip="t.openLetter + ' · ' + (x.last.subject || t.noSubject)" @click="openMessage(x.last)"><span class="mail-dot" :style="{ background: laneColor(x.account) }" /><span class="mail-ell">{{ x.last.subject || t.noSubject }}</span><time class="mail-date">{{ shortDate(x.last.date, locale) }}</time></button>
      <div v-if="!others.length" class="mail-dim">{{ t.firstLetter }}</div>
    </div>
  </div>
</template>
