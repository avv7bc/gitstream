<script setup lang="ts">
// Правая колонка: кто написал, о каком репозитории письмо и что ещё было от этого человека.
import { computed, shallowRef, watch } from "vue";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import type { CommitInfo } from "@/types";
import type { MailMessage } from "@/types/mail";
import { findCommit } from "@/utils/mailGit";
import { buildThreads, shortDate } from "@/utils/mailThreads";
import MailAvatar from "./MailAvatar.vue";
import MailGitChip from "./MailGitChip.vue";
import MailIcon from "./MailIcon.vue";

const emit = defineEmits<{ repo: [m: MailMessage] }>();
const { selectedThread, messages, prefs, isMine, laneColor, repoFor, openMessage } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);

const person = computed(() => {
  const l = selectedThread.value?.messages ?? [];
  return [...l].reverse().find((m) => !isMine(m))?.from ?? l[0]?.to[0] ?? null;
});
const letter = computed(() => {
  const l = [...(selectedThread.value?.messages ?? [])].reverse();
  return l.find((m) => m.git && (m.git.pr || m.git.issue || m.git.sha || m.git.tag)) ?? l.find((m) => m.git) ?? null;
});
const repoPath = computed(() => repoFor(letter.value?.git ?? null));
const others = computed(() => {
  const e = person.value?.email.toLowerCase();
  if (!e) return [];
  return buildThreads(messages.value, (m) => m.from.email.toLowerCase() === e && m.role !== "spam" && m.role !== "trash")
    .filter((x) => !x.messages.some((m) => selectedThread.value!.messages.includes(m))).slice(0, 5);
});

const commits = shallowRef<CommitInfo[]>([]);
const found = shallowRef<CommitInfo | null>(null);
let seq = 0;
// По значению, а не по объекту: лента перечитывается при каждой проверке почты.
watch(() => JSON.stringify([repoPath.value, letter.value?.git ?? null]), async () => {
  const n = ++seq;
  const path = repoPath.value;
  const git = letter.value?.git;
  commits.value = [];
  found.value = null;
  if (!path || !git) return;
  const log = await invoke<CommitInfo[]>("get_log", { repoPath: path, limit: 300 }, { silent: true }).catch(() => [] as CommitInfo[]);
  if (n !== seq) return;
  found.value = findCommit(git, log);
  const i = found.value ? log.indexOf(found.value) : 0;
  commits.value = log.slice(i, i + 4);
}, { immediate: true });
</script>

<template>
  <div class="mail-panel mail-context">
    <div class="panel-title-bar"><span class="panel-title mail-grow">{{ t.context }}</span><button class="toolbar-btn icon-only small" :title="t.hideContext" :aria-label="t.hideContext" @click="prefs.context = false"><MailIcon name="right" /></button></div>
    <div v-if="!person" class="mail-empty"><span>{{ t.contextEmpty }}</span></div>
    <div v-else class="mail-scroll mail-context-body">
      <div class="mail-line mail-person"><MailAvatar :person="person" :size="28" /><div class="mail-item-main"><b class="mail-ell">{{ person.name || person.email }}</b><div v-if="person.name" class="mail-dim mail-ell" :title="person.email">{{ person.email }}</div></div></div>
      <template v-if="letter?.git">
        <h3>{{ t.repository }}</h3>
        <div class="mail-line"><MailIcon name="repo" /><b class="mail-ell" :title="letter.git.slug">{{ letter.git.slug }}</b><MailGitChip v-if="letter.git.pr || letter.git.issue || letter.git.tag || letter.git.sha" :git="letter.git" /></div>
        <template v-if="repoPath">
          <button v-for="c in commits" :key="c.oid" class="mail-commit" :class="{ on: c.oid === found?.oid }" @click="emit('repo', letter)"><i /><span class="mail-item-main"><span class="mail-ell">{{ c.message.split("\n", 1)[0] }}</span><span class="mail-dim mail-mono mail-ell">{{ c.short_oid }} {{ c.author }}</span></span></button>
          <button class="btn btn-secondary mail-wide" @click="emit('repo', letter)"><MailIcon name="branch" />{{ t.openInRepo }}</button>
        </template>
        <div v-else class="mail-dim">{{ t.repoNotAdded }}</div>
      </template>
      <h3>{{ t.otherLetters }}</h3>
      <button v-for="x in others" :key="x.key" class="mail-row flush" @click="openMessage(x.last)"><span class="mail-dot" :style="{ background: laneColor(x.account) }" /><span class="mail-ell">{{ x.last.subject || t.noSubject }}</span><time class="mail-date">{{ shortDate(x.last.date, locale) }}</time></button>
      <div v-if="!others.length" class="mail-dim">{{ t.firstLetter }}</div>
    </div>
  </div>
</template>
