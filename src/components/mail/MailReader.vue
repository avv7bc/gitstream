<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { messageKey, type MailThread } from "@/utils/mailThreads";
import type { MailMessage } from "@/types/mail";
import MailComposer from "./MailComposer.vue";
import MailGitStrip from "./MailGitStrip.vue";
import MailIcon from "./MailIcon.vue";
import MailLetter from "./MailLetter.vue";

const emit = defineEmits<{ letterMenu: [e: MouseEvent, m: MailMessage]; moveMenu: [e: MouseEvent, t: MailThread]; patch: [m: MailMessage, index: number | null]; repo: [m: MailMessage]; remove: [t: MailThread] }>();
const { accounts, selectedThread, selectedKey, folder, compose, isMine, reply, archive, trash, moveThread, toggleStar, toggleUnread, showWizard } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);

const letters = computed(() => selectedThread.value?.messages ?? []);
const main = computed(() => letters.value.find((m) => messageKey(m) === selectedKey.value) ?? letters.value[letters.value.length - 1]);
const git = computed(() => [...letters.value].reverse().find((m) => m.git && (m.git.pr || m.git.issue || m.git.sha || m.git.tag)) ?? letters.value.find((m) => m.git));

// Раскрыто выбранное и то, что было непрочитанным в момент открытия.
const opened = ref(new Set<string>());
const scroller = ref<HTMLElement | null>(null);
watch(() => selectedThread.value?.key, (_, old) => {
  // Перешли к другому письму с недописанным ответом — он сохранится в черновиках.
  if (old && compose.value?.place === "inline") window.dispatchEvent(new Event("gitstream:mail-compose-close"));
  opened.value = new Set(letters.value.filter((m) => m.unread || m === main.value).map(messageKey));
  void nextTick(() => {
    const e = scroller.value;
    const first = e?.querySelector<HTMLElement>(".mail-letter.open");
    if (e && first) e.scrollTop = first.offsetTop - e.offsetTop - 12;
  });
}, { immediate: true });
watch(selectedKey, (k) => { if (k) opened.value = new Set([...opened.value, k]); });
function toggle(m: MailMessage) {
  const s = new Set(opened.value);
  if (!s.delete(messageKey(m))) s.add(messageKey(m));
  opened.value = s;
}
const inline = computed(() => (compose.value?.place === "inline" ? compose.value : null));
watch(inline, async (c) => { if (c) { await nextTick(); scroller.value?.scrollTo({ top: scroller.value.scrollHeight }); } });
const replyTo = computed(() => [...letters.value].reverse().find((m) => m.role !== "drafts") ?? main.value);
defineExpose({ replyTo });
</script>

<template>
  <div class="mail-panel mail-reader">
    <div v-if="!accounts.length" class="mail-empty"><MailIcon name="mail" :size="22" /><b>{{ t.noAccounts }}</b><span>{{ t.noAccountsText }}</span><button class="btn btn-primary" @click="showWizard()">{{ t.addTitle }}</button></div>
    <div v-else-if="!selectedThread" class="mail-empty"><MailIcon name="open" :size="22" /><b>{{ t.pickLetter }}</b><span>{{ t.pickLetterText }}</span></div>
    <template v-else>
      <div class="mail-reader-head">
        <div class="panel-title-bar">
          <button class="toolbar-btn icon-only small mail-to-feed" :title="t.feed" :aria-label="t.feed" @click="selectedKey = null">
            <MailIcon name="back" :size="16" />
          </button>
          <h1 class="mail-grow mail-ell" :title="letters[0].subject || t.noSubject">{{ letters[0].subject || t.noSubject }}</h1>
          <button class="toolbar-btn icon-only small" :title="selectedThread.starred ? t.unstar : t.star" :aria-label="selectedThread.starred ? t.unstar : t.star" @click="toggleStar(selectedThread)"><MailIcon name="star" :class="{ 'mail-starred': selectedThread.starred }" :fill="selectedThread.starred" :size="16" /></button>
        </div>
        <div class="mail-actions">
          <button class="toolbar-btn" :title="`${t.reply} (R)`" @click="reply(replyTo, 'reply')"><MailIcon name="reply" />{{ t.reply }}</button>
          <button class="toolbar-btn icon-only" :title="`${t.replyAll} (A)`" :aria-label="t.replyAll" @click="reply(replyTo, 'all')"><MailIcon name="replyAll" /></button>
          <button class="toolbar-btn icon-only" :title="`${t.forward} (F)`" :aria-label="t.forward" @click="reply(replyTo, 'forward')"><MailIcon name="forward" /></button>
          <span class="mail-sep" />
          <button v-if="['archive', 'trash'].includes(String(folder))" class="toolbar-btn" @click="moveThread(selectedThread, 'inbox', t.moved)"><MailIcon name="inbox" />{{ t.toInbox }}</button>
          <button v-else-if="folder === 'spam'" class="toolbar-btn" @click="moveThread(selectedThread, 'inbox', t.moved)"><MailIcon name="inbox" />{{ t.notSpam }}</button>
          <button v-else class="toolbar-btn icon-only" :title="`${t.toArchive} (E)`" :aria-label="t.toArchive" @click="archive(selectedThread)"><MailIcon name="archive" /></button>
          <button v-if="folder === 'trash'" class="toolbar-btn" @click="emit('remove', selectedThread)"><MailIcon name="trash" />{{ t.deleteForever }}</button>
          <button v-else class="toolbar-btn icon-only" :title="`${t.toTrash} (Del)`" :aria-label="t.toTrash" @click="trash(selectedThread)"><MailIcon name="trash" /></button>
          <button class="toolbar-btn icon-only" :title="`${t.readUnread} (U)`" :aria-label="t.readUnread" @click="toggleUnread(selectedThread)"><MailIcon name="mail" /></button>
          <button class="toolbar-btn icon-only" :title="t.move" :aria-label="t.move" @click="emit('moveMenu', $event, selectedThread)"><MailIcon name="custom" /></button>
        </div>
        <MailGitStrip v-if="git" :letter="git" @repo="emit('repo', git)" />
      </div>
      <div ref="scroller" class="mail-scroll mail-letters">
        <MailLetter v-for="m in letters" :key="messageKey(m)" :letter="m" :open="opened.has(messageKey(m))" @toggle="toggle(m)" @menu="(e, x) => emit('letterMenu', e, x)" @patch="(x, i) => emit('patch', x, i)" />
        <div v-if="inline" class="mail-inline"><MailComposer :key="inline.id" :draft="inline" /></div>
        <button v-else class="mail-reply-ph" @click="reply(replyTo, 'reply')"><MailIcon name="reply" /><span class="mail-ell">{{ t.reply }}<template v-if="replyTo && !isMine(replyTo)">: {{ replyTo.from.name || replyTo.from.email }}</template></span></button>
      </div>
    </template>
  </div>
</template>
