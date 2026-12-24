<script setup lang="ts">
// Одно письмо в переписке: шапка, тело, вложения.
import { computed, ref, watch } from "vue";
import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { explain, mailError, useMail } from "@/composables/useMail";
import type { MailAttachment, MailBody, MailError, MailMessage } from "@/types/mail";
import { shortDate, splitQuote, messageKey, validEmail } from "@/utils/mailThreads";
import MailAvatar from "./MailAvatar.vue";
import MailHtml from "./MailHtml.vue";
import MailIcon from "./MailIcon.vue";

const props = defineProps<{ letter: MailMessage; open: boolean }>();
const emit = defineEmits<{ toggle: []; menu: [e: MouseEvent, m: MailMessage]; patch: [m: MailMessage, index: number | null]; preview: [m: MailMessage, index: number | null] }>();
const { status, prefs, isMine, myEmails, loadBody, reply, editDraft, composeNew, fail } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);

const body = ref<MailBody | null>(null);
const error = ref<MailError | null>(null);
const showOnce = ref(false);
const sender = computed(() => props.letter.from.email.trim().toLowerCase());
const images = computed(() => prefs.value.html && (showOnce.value || prefs.value.images === "always" ||
  (props.letter.role !== "spam" && prefs.value.trusted.includes(sender.value))));
function allowSender() {
  if (!prefs.value.trusted.includes(sender.value)) prefs.value.trusted.push(sender.value);
}
const quoteOpen = ref(false);
let seq = 0;
async function load() {
  const n = ++seq;
  error.value = null;
  try {
    const b = await loadBody(props.letter, images.value);
    if (n === seq) body.value = b;
  } catch (e) {
    if (n === seq) error.value = mailError(e);
  }
}
watch(() => messageKey(props.letter), () => { showOnce.value = false; quoteOpen.value = false; });
watch([() => props.open, () => messageKey(props.letter), images], ([open], last) => {
  if (last && (last[1] !== messageKey(props.letter) || last[2] !== images.value)) {
    ++seq;
    body.value = null;
  }
  if (open && !body.value) void load();
}, { immediate: true });
const parts = computed(() => splitQuote(body.value?.text ?? ""));
// Ссылки в тексте: разбиваем на куски, чтобы не собирать HTML из строк.
const chunks = (s: string) => s.split(/(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g).map((x, i) => ({ x, link: i % 2 === 1 }));
const openLink = (url: string) => void invoke("open_url", { url }).catch(() => undefined);

const people = (l: MailMessage["to"]) => l.map((p) => (myEmails.value.has(p.email.toLowerCase()) ? t.value.toYou : p.name || p.email)).join(", ");
const fullDate = computed(() => new Date(props.letter.date * 1000).toLocaleString(locale.value, { dateStyle: "medium", timeStyle: "short" }));
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const ext = (n: string) => (n.includes(".") ? n.split(".").pop()!.slice(0, 5).toUpperCase() : "FILE");

async function saveFile(a: MailAttachment) {
  const m = props.letter;
  try {
    const path = await save({ defaultPath: a.name.replace(/[\\/:*?"<>|]/g, "_") });
    if (!path) return;
    await invoke("mail_save_attachment", { account: m.account, folder: m.folder, uid: m.uid, index: a.index, path });
    status(t.value.fileSaved);
  } catch (e) {
    fail(t.value.failed.file, e);
  }
}
</script>

<template>
  <article class="mail-letter" :class="{ open }" @contextmenu.prevent.stop="emit('menu', $event, letter)">
    <header :aria-expanded="open" role="button" tabindex="0" @click="emit('toggle')" @keydown.enter.self="emit('toggle')">
      <MailAvatar :person="letter.from" :size="open ? 28 : 21" />
      <div class="mail-item-main">
        <div class="mail-line"><strong v-if="!open && letter.role === 'drafts'" class="mail-draft">{{ t.draft }}</strong><MailIcon v-if="!open && letter.attachments" name="clip" :size="12" /><b class="mail-ell" :title="letter.from.email">{{ isMine(letter) ? t.you : letter.from.name || letter.from.email }}</b><span class="mail-dim mail-ell">{{ open ? letter.from.email : letter.snippet }}</span></div>
        <div v-if="open" class="mail-dim mail-ell">{{ t.to }}: {{ people(letter.to) || t.noRecipient }}<template v-if="letter.cc.length">, {{ t.copy }}: {{ people(letter.cc) }}</template></div>
      </div>
      <time class="mail-date" :title="fullDate">{{ open ? fullDate : shortDate(letter.date, locale) }}</time>
      <template v-if="open">
        <button v-if="letter.role !== 'drafts'" class="toolbar-btn icon-only small" v-tooltip="t.reply" :aria-label="t.reply" @click.stop="reply(letter, 'reply')"><MailIcon name="reply" /></button>
        <button class="toolbar-btn icon-only small" v-tooltip="t.moreActions" :aria-label="t.moreActions" @click.stop="emit('menu', $event, letter)"><MailIcon name="more" /></button>
      </template>
    </header>
    <div v-if="open" class="mail-letter-body">
      <div v-if="letter.role === 'drafts'" class="mail-note"><b>{{ t.draft }}</b><span class="mail-grow" /><button class="btn btn-secondary small" v-tooltip="t.continueDraft + ' · ' + t.draft" @click="editDraft(letter)">{{ t.continueDraft }}</button></div>
      <div v-if="error" class="mail-note bad" role="alert"><MailIcon name="alert" /><div class="mail-grow">{{ explain(error) }}<div class="mail-dim">{{ error.message }}</div></div><button class="btn btn-secondary small" v-tooltip="t.retry" @click="load">{{ t.retry }}</button></div>
      <div v-else-if="!body" class="mail-line mail-dim"><span class="mail-spin" />{{ t.loadingBody }}</div>
      <template v-if="body">
        <div v-if="prefs.html && body.blocked_images && !images" class="mail-note blocked-images">
          <span>{{ t.imagesBlocked }}</span>
          <button class="btn btn-secondary small" v-tooltip="t.showImages" @click="showOnce = true">{{ t.showImages }}</button>
          <button v-if="letter.role !== 'spam' && validEmail(sender)" class="btn btn-secondary small"
            v-tooltip="t.preferences.trust + ' · ' + sender" @click="allowSender">{{ t.preferences.trust }}</button>
        </div>
        <MailHtml v-if="prefs.html && body.html !== null" :html="body.html" :paper="body.styled" @write="composeNew" />
        <template v-else>
          <div class="mail-text"><template v-for="(c, i) in chunks(parts.body)" :key="i"><a v-if="c.link" href="#" @click.prevent="openLink(c.x)">{{ c.x }}</a><template v-else>{{ c.x }}</template></template></div>
          <template v-if="parts.quote"><button class="mail-quote-btn" v-tooltip="quoteOpen ? t.hideQuote : t.showQuote" :aria-expanded="quoteOpen" @click="quoteOpen = !quoteOpen">{{ quoteOpen ? t.hideQuote : t.showQuote }}</button><div v-if="quoteOpen" class="mail-text mail-quote">{{ parts.quote }}</div></template>
        </template>
        <div v-if="body.attachments.length || body.inline_patch" class="mail-files">
          <div v-for="a in body.attachments" :key="a.index" class="mail-line">
          <button class="mail-file" v-tooltip="t.work.preview + ' · ' + a.name" @click="emit('preview', letter, a.index)"><span class="mail-ext" :class="{ patch: a.patch }">{{ ext(a.name) }}</span><span class="mail-item-main"><span class="mail-ell">{{ a.name }}</span><span class="mail-dim">{{ size(a.size) }}</span></span></button>
          <button class="toolbar-btn icon-only" v-tooltip="t.saveFile + ' · ' + a.name" :aria-label="t.saveFile" @click="saveFile(a)"><MailIcon name="fetch" /></button>
          </div>
          <button v-if="body.inline_patch" class="btn btn-secondary" v-tooltip="t.work.preview" @click="emit('preview', letter, null)">{{ t.work.preview }}</button>
          <button v-for="a in body.attachments.filter((x) => x.patch)" :key="`p${a.index}`" class="btn btn-secondary" v-tooltip="t.applyPatch + ' · ' + a.name" @click="emit('patch', letter, a.index)"><MailIcon name="patch" />{{ t.applyPatch }}</button>
          <button v-if="body.inline_patch" v-tooltip="t.applyPatchText" class="btn btn-secondary" @click="emit('patch', letter, null)"><MailIcon name="patch" />{{ t.applyPatch }}</button>
        </div>
      </template>
    </div>
  </article>
</template>

<style scoped>
.blocked-images { flex-wrap: wrap; gap: 6px; }
.blocked-images span { flex: 1 1 240px; }
</style>
