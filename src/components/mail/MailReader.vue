<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import DOMPurify from "dompurify";
import { ArrowLeft, ChevronDown, GitCommitHorizontal, MailOpen, Paperclip } from "@lucide/vue";
import {
  currentHeader,
  mailLabels as t,
  openMessage,
  saveAttachment,
  type MailState,
} from "@/composables/useMail";
import { useRepo } from "@/composables/useRepo";
import { useLog } from "@/composables/useLog";
import { commitLink, type CommitLink, type MailRepo } from "@/utils/mail";

const { state: s, repos } = defineProps<{ state: MailState; repos: MailRepo[] }>();
defineEmits<{ jump: [link: CommitLink] }>();
const { repoPath } = useRepo();
const { commits } = useLog();
const header = computed(() => currentHeader(s));
const references = computed(() => {
  const mail = s.content;
  return mail ? [header.value?.subject, mail.text.slice(0, 32000), mail.html?.slice(0, 32000)].join(" ") : "";
});
const target = computed(() =>
  references.value ? commitLink(references.value, repos, repoPath.value, commits.value) : null,
);
const expanded = ref(false);
const plain = ref(false);
const reader = ref<HTMLElement>();
const theme = ref("");
const html = computed(() => {
  if (!s.content?.html) return "";
  // No attributes that can load resources, submit forms, navigate, style the
  // host UI or reach Tauri. The frame additionally has an opaque origin.
  const body = DOMPurify.sanitize(s.content.html, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "div",
      "span",
      "section",
      "article",
      "header",
      "footer",
      "b",
      "i",
      "em",
      "strong",
      "u",
      "s",
      "pre",
      "code",
      "blockquote",
      "ul",
      "ol",
      "li",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "td",
      "th",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "small",
      "sup",
      "sub",
    ],
    ALLOWED_ATTR: ["colspan", "rowspan", "dir", "lang"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  return (
    "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">" +
    "<style>" +
    theme.value +
    "</style>" +
    body
  );
});
function updateTheme() {
  const panel = getComputedStyle(reader.value!);
  const surface = panel.getPropertyValue("--bg-secondary");
  const border = panel.getPropertyValue("--border");
  theme.value = `
    html { background:${panel.backgroundColor}; color:${panel.color}; }
    body { margin:18px; padding:22px; background:${surface}; border:1px solid ${border}; border-radius:6px; font:14px/1.55 Ubuntu,Arial,sans-serif; overflow-wrap:anywhere; }
    table { max-width:100%; border-collapse:collapse; } td,th { padding:3px; }
    pre { white-space:pre-wrap; } h1,h2,h3 { font-weight:500; line-height:1.3; }
    hr { border:0; border-top:1px solid ${border}; }
    blockquote { margin:1em; padding-left:1em; border-left:2px solid ${border}; }
    body > :first-child { margin-top:0; } body > :last-child { margin-bottom:0; }
    @media(max-width:420px) { body { margin:9px; padding:14px; } }
  `;
}
const observer = new MutationObserver(updateTheme);
onMounted(() => {
  updateTheme();
  observer.observe(document.documentElement, { attributes: true });
  if (reader.value) reader.value.scrollTop = s.bodyTop;
});
onBeforeUnmount(() => observer.disconnect());
watch([() => s.uid, () => s.folder], () => {
  expanded.value = plain.value = false;
  if (reader.value) reader.value.scrollTop = 0;
});
</script>

<template>
  <article ref="reader" class="mail-reader" @scroll="s.bodyTop = reader?.scrollTop ?? 0">
    <button class="back" @click="s.opened = false"><ArrowLeft :size="14" />{{ t.back }}</button>
    <template v-if="header">
      <div class="read-head">
        <h2>{{ header.subject || t.noSubject }}</h2>
        <div class="sender">
          <div class="avatar">{{ (header.sender || header.email || "?").slice(0, 1).toUpperCase() }}</div>
          <div class="who">
            <strong>{{ header.sender || header.email }}</strong>
            <span>{{ t.to }}: {{ s.content?.to || s.address }}</span>
          </div>
          <time v-if="header.date">{{ new Date(header.date * 1000).toLocaleString() }}</time>
          <button :title="header.email" @click="expanded = !expanded"><ChevronDown :size="15" /></button>
        </div>
        <p v-if="expanded">{{ header.sender }} &lt;{{ header.email }}&gt;</p>
        <div v-if="target || html || s.content?.files.length" class="extras">
          <button v-if="target" class="jump" :title="target.path" @click="$emit('jump', target)">
            <GitCommitHorizontal :size="16" /> {{ t.jump.replace("{name}", target.name) }} ·
            {{ target.oid.slice(0, 8) }}
          </button>
          <button v-if="html" @click="plain = !plain">{{ plain ? "HTML" : t.text }}</button>
          <button
            v-for="(file, i) in s.content?.files"
            :key="i"
            :title="t.save"
            @click="saveAttachment(s, i)"
          >
            <Paperclip :size="14" /> {{ file.name }} · {{ Math.ceil(file.size / 1024) }} KB
          </button>
        </div>
      </div>
      <div v-if="s.reading" class="mail-empty">{{ t.loading }}</div>
      <div v-else-if="s.readError" class="mail-empty">
        {{ s.readError }}
        <button class="btn btn-secondary" @click="openMessage(s, header)">{{ t.retry }}</button>
      </div>
      <iframe
        v-else-if="html && !plain"
        sandbox=""
        referrerpolicy="no-referrer"
        :title="header.subject"
        :srcdoc="html"
      />
      <div v-else class="plain">{{ s.content?.text }}</div>
    </template>
    <div v-else class="mail-empty"><MailOpen :size="26" />{{ t.choose }}</div>
  </article>
</template>

<style scoped>
.mail-reader {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  overflow: auto;
  background: var(--bg-primary);
  user-select: text;
  overflow-wrap: anywhere;
}
.read-head {
  padding: 17px 20px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
  font-size: var(--font-size-sm);
}
h2 {
  font-size: 1.35em;
  line-height: 1.4;
  font-weight: 500;
  margin: 0 0 16px;
}
.sender,
.extras,
button {
  display: flex;
  align-items: center;
  gap: 9px;
}
.avatar {
  display: grid;
  place-items: center;
  flex: none;
  height: 35px;
  width: 35px;
  background: var(--statusbar-bg);
  color: var(--statusbar-fg);
  font-weight: 600;
  font-size: 16px;
  border-radius: 50%;
}
.who {
  display: grid;
  flex: 1;
  gap: 3px;
}
time,
span,
p {
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
}
p,
.extras {
  margin-top: 12px;
}
.extras {
  flex-wrap: wrap;
}
.extras button {
  padding: 5px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  max-width: 100%;
}
.extras button:hover {
  background: var(--bg-hover);
}
.extras .jump {
  color: var(--blue);
}
.back {
  display: none;
  padding: 7px;
  color: var(--text-secondary);
}
iframe {
  flex: 1;
  width: 100%;
  border: 0;
  min-height: 200px;
}
.plain {
  white-space: pre-wrap;
  font-size: var(--font-size);
  padding: 20px;
  line-height: 1.55;
}
@media (max-width: 850px) {
  .back {
    display: flex;
  }
}
</style>
