<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { ArrowDownUp, CheckCheck, ChevronLeft, ChevronRight, Inbox, Rows3, Star } from "@lucide/vue";
import {
  compactMail,
  goFolder,
  mailLabels as t,
  markSeen,
  openMessage,
  refreshMailbox,
  toggleStar,
  visibleMessages,
  type MailState,
} from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { usePanelResize } from "@/layouts/usePanelResize";
import type { CommitLink, MailRepo } from "@/utils/mail";
import MailReader from "./MailReader.vue";
const { state: s } = defineProps<{ state: MailState; repos: MailRepo[] }>();
defineEmits<{ jump: [link: CommitLink] }>();
const { locale } = useI18n();
const sizes = usePanelResize("gitstream-mail-layout", { list: { initial: null, min: 180, axis: "x" } });
const list = ref<HTMLElement>();
const scroll = ref<HTMLElement>();
const messages = computed(() => visibleMessages(s));
const unread = computed(() => messages.value.filter((m) => !m.seen).map((m) => m.uid));
const title = computed(() => {
  if (s.filter !== "all") return t.value[s.filter];
  const folder = s.folders.find((f) => f.id === s.folder);
  return folder ? (folder.role === "folder" ? folder.name : t.value[folder.role]) : s.folder;
});
function date(ts: number | null) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(locale.value, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(locale.value, { day: "numeric", month: "short" });
}
function compact() {
  compactMail.value = !compactMail.value;
  localStorage.setItem("gitstream:compact-mail", compactMail.value ? "1" : "0");
}
function navigate(delta: number) {
  const index = messages.value.findIndex((m) => m.uid === s.uid);
  const next = messages.value[index + delta];
  if (next) void openMessage(s, next);
}
onMounted(() => {
  if (scroll.value) scroll.value.scrollTop = s.listTop;
});
watch(
  () => s.uid,
  async () => {
    await nextTick();
    scroll.value?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  },
);
watch(
  () => [s.query, s.folder, s.filter, s.page],
  () => {
    if (scroll.value) scroll.value.scrollTop = 0;
  },
);
</script>
<template>
  <div class="mail-view" :class="{ opened: s.opened }">
    <section ref="list" class="letter-pane" :style="{ width: sizes.px('list') }">
      <div class="mail-heading">
        <span>{{ title }}</span><small>{{ s.query !== s.search ? messages.length : s.data?.total }}</small>
        <button :title="s.reverse ? t.oldFirst : t.newFirst" @click="s.reverse = !s.reverse">
          <ArrowDownUp :size="14" />
        </button>
        <button :title="t.compact" :aria-pressed="compactMail" @click="compact"><Rows3 :size="14" /></button>
        <button
          :disabled="!unread.length || s.loading || s.updating"
          :title="t.readPage"
          @click="markSeen(s, unread, true)"
        >
          <CheckCheck :size="15" />
        </button>
      </div>
      <div v-if="s.error" class="mail-error" role="alert">
        {{ s.error }} <button @click="refreshMailbox(s)">{{ t.retry }}</button>
      </div>
      <div
        ref="scroll"
        class="letters"
        tabindex="0"
        @scroll="s.listTop = scroll?.scrollTop ?? 0"
        @keydown.up.prevent="navigate(-1)"
        @keydown.down.prevent="navigate(1)"
      >
        <div
          v-for="m in messages"
          :key="m.uid"
          class="letter"
          :class="{ selected: m.uid === s.uid, unseen: !m.seen }"
        >
          <button
            class="indicator"
            :disabled="s.loading || s.updating"
            :title="m.seen ? t.unread : t.read"
            @click="markSeen(s, [m.uid], !m.seen)"
          >
            <i />
          </button>
          <button class="summary" :title="m.subject" @click="openMessage(s, m)">
            <span class="sender">{{ m.sender || m.email }}</span>
            <time>{{ date(m.date) }}</time>
            <span class="subject">{{ m.subject || t.noSubject }}</span>
            <span v-if="!compactMail" class="preview">{{ m.preview || m.email }}</span>
          </button>
          <button
            class="star"
            :disabled="s.loading || s.updating"
            :title="m.starred ? t.unstar : t.star"
            @click="toggleStar(s, m)"
          >
            <Star :size="13" :class="{ gold: m.starred }" />
          </button>
        </div>
        <div v-if="!messages.length" class="mail-empty">
          <Inbox :size="24" />{{ s.loading ? t.loading : t.empty }}
        </div>
      </div>
      <div v-if="s.page || s.data?.more" class="pages">
        <button
          :title="t.newer"
          :disabled="!s.page"
          @click="goFolder(s, s.folder, s.filter, s.page - 1, s.search)"
        >
          <ChevronLeft :size="15" /> {{ t.newer }}
        </button>
        {{ s.page + 1 }}
        <button
          :title="t.older"
          :disabled="!s.data?.more"
          @click="goFolder(s, s.folder, s.filter, s.page + 1, s.search)"
        >
          {{ t.older }} <ChevronRight :size="15" />
        </button>
      </div>
    </section>
    <div class="resize-handle-v" @mousedown="sizes.start($event, 'list', list)" />
    <MailReader :state="s" :repos="repos" @jump="$emit('jump', $event)" />
  </div>
</template>
<style>
.mail-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  flex: none;
  padding: 0 8px;
  background: var(--bg-tertiary);
  border-bottom: 1px solid var(--border-subtle);
  text-transform: uppercase;
  font-weight: 500;
  font-size: var(--font-size-xs);
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.mail-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100px;
  gap: 10px;
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  padding: 10px;
}
</style>
<style scoped>
.mail-view {
  display: flex;
  flex: 1;
  min-width: 0;
  overflow: hidden;
}
.letter-pane {
  display: flex;
  flex: none;
  flex-direction: column;
  width: 40%;
  max-width: 70%;
  min-width: 220px;
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-subtle);
  container-type: inline-size;
}
.mail-heading small {
  margin-right: auto;
  font-size: inherit;
}
.mail-heading button,
.pages button {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
}
.mail-heading button:enabled:hover,
.pages button:enabled:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
button:disabled {
  opacity: 0.4;
  cursor: default;
}
button[aria-pressed="true"] {
  color: var(--blue);
}
.mail-error {
  font-size: var(--font-size-sm);
  color: var(--red);
  padding: 9px;
}
.mail-error button {
  color: var(--blue);
}
.letters {
  flex: 1;
  overflow: auto;
  outline: none;
}
.letter {
  position: relative;
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-sm);
}
.letter:hover {
  background: var(--bg-hover);
}
.letter.selected {
  background: color-mix(in srgb, var(--bg-active) 52%, var(--bg-secondary));
  box-shadow: inset 2px 0 var(--accent);
}
.summary {
  display: grid;
  width: 100%;
  grid-template-columns: 1fr auto;
  gap: 3px 6px;
  text-align: left;
  padding: 9px 10px 9px 24px;
  line-height: 1.4;
}
span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subject,
.preview {
  grid-column: 1 / -1;
}
.subject {
  padding-right: 21px;
  color: var(--text-secondary);
}
.sender {
  font-weight: 500;
}
.unseen .sender,
.unseen .subject {
  font-weight: 600;
  color: var(--text-primary);
}
time,
.preview {
  font-size: var(--font-size-xs);
  color: color-mix(in srgb, var(--text-secondary) 60%, var(--text-muted));
}
.selected time,
.selected .preview {
  color: var(--text-secondary);
}
.selected .subject {
  color: var(--text-primary);
}
.indicator,
.star {
  position: absolute;
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
}
.indicator {
  top: 9px;
  left: 3px;
}
.indicator i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.unseen i {
  background: var(--blue);
}
.indicator:hover i {
  outline: 1px solid var(--blue);
}
.star {
  right: 6px;
  top: calc(12px + 1.4em);
  color: var(--text-muted);
}
.star:hover {
  color: var(--yellow);
}
.gold {
  color: var(--yellow);
  fill: currentColor;
}
.pages {
  border-top: 1px solid var(--border);
  padding: 5px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
}
@container (min-width:540px) {
  .summary {
    grid-template-columns: 27% 1fr auto;
    padding: 10px 12px 10px 45px;
    gap: 10px;
  }
  .subject {
    grid-column: 2;
    grid-row: 1;
    padding: 0;
  }
  time {
    grid-column: 3;
  }
  .star {
    left: 21px;
    top: 9px;
  }
  .preview {
    display: none;
  }
}
@media (max-width: 850px) {
  .mail-view:not(.opened) .mail-reader,
  .opened .letter-pane,
  .resize-handle-v {
    display: none;
  }
  .letter-pane {
    width: 100% !important;
    min-width: 0;
    max-width: 100%;
  }
}
</style>
