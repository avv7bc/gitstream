<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { explain, mailError, useMail, type Compose } from "@/composables/useMail";
import type { CommitInfo } from "@/types";
import type { MailOutgoing, MailPerson } from "@/types/mail";
import { parsePeople, validEmail } from "@/utils/mailThreads";
import { localDate } from "@/composables/mailTools";
import { treeRepos } from "@/utils/mailGit";
import MailHtml from "./MailHtml.vue";
import MailIcon from "./MailIcon.vue";

const props = defineProps<{ draft: Compose }>();
const { tools, accounts, recoverCompose, compose, knownPeople, accountOf, laneColor, send, saveDraft, discardCompose, fail } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);

type Field = "to" | "cc" | "bcc";
const f = reactive({
  account: props.draft.account, subject: props.draft.subject, files: [...props.draft.files], attached: [...props.draft.attached],
  to: [...props.draft.to], cc: [...props.draft.cc], bcc: [...props.draft.bcc],
});
const typed = reactive<Record<Field, string>>({ to: "", cc: "", bcc: "" });
const showCc = ref(f.cc.length > 0 || f.bcc.length > 0);
const fields = computed<Field[]>(() => (showCc.value ? ["to", "cc", "bcc"] : ["to"]));
const label = (k: Field) => ({ to: t.value.to, cc: t.value.cc, bcc: t.value.bcc })[k];
const textEl = ref<HTMLElement | null>(null);
const inputs: Partial<Record<Field, HTMLInputElement>> = {};
const setInput = (k: Field, e: unknown) => { if (e instanceof HTMLInputElement) inputs[k] = e; };
const error = ref("");
const detail = ref("");
const busy = ref(false);
// Восстановленное после сбоя письмо уже содержит правки.
const edited = ref(!!props.draft.restored || (!props.draft.draft && props.draft.attached.length > 0));
const schedule = ref(false);
const when = ref(localDate(Date.now() + 3600000));
const templates = ref(false);
const templateName = ref("");
const footer = ref<HTMLElement>();
watch([showCc, schedule, templates, () => f.files.length, error], () => {
  if (props.draft.place === "inline") footer.value?.scrollIntoView({ block: "nearest" });
}, { flush: "post" });
function saveTemplate() {
  const name = templateName.value.trim();
  let text = textEl.value?.innerText.trim() ?? "";
  const signature = accountOf(f.account)?.signature.trim();
  if (signature && (text === signature || text.endsWith("\n" + signature))) {
    text = text.slice(0, -signature.length).trimEnd();
  }
  if (!name || !text) { textEl.value?.focus(); return; }
  tools.value.templates.push({ name, text, subject: f.subject });
  templateName.value = "";
  templates.value = false;
}
const pendingTemplate = ref<{ text: string; subject: string; slots: { name: string; value: string }[] }>();
const slotPattern = /\{\{([^{}\n]{1,60})\}\}/g;
function chooseTemplate(text: string, subject: string) {
  const content = text + (f.subject ? "" : "\n" + subject);
  const names = new Set([...content.matchAll(slotPattern)].map(m => m[1].trim()));
  if (!names.size) return insertTemplate(text, subject);
  pendingTemplate.value = { text, subject, slots: [...names].map(name => ({ name, value: "" })) };
}
function fillTemplate() {
  const template = pendingTemplate.value;
  if (!template || template.slots.some(s => !s.value.trim())) return;
  const values = new Map(template.slots.map(s => [s.name, s.value]));
  const fill = (s: string) => s.replace(slotPattern, (_, name: string) => values.get(name.trim()) ?? "");
  insertTemplate(fill(template.text), fill(template.subject));
  pendingTemplate.value = undefined;
}
function insertTemplate(text: string, subject: string) {
  if (!f.subject) f.subject = subject;
  textEl.value?.focus();
  document.execCommand("insertText", false, text);
  edited.value = true;
  templates.value = false;
}
let closed = false;

// --- адресаты с подсказками
const active = ref<Field | null>(null);
const pick = ref(0);
const hints = computed(() => {
  const q = active.value ? typed[active.value].trim().toLowerCase() : "";
  if (!q) return [];
  const taken = new Set([...f.to, ...f.cc, ...f.bcc].map((p) => p.email.toLowerCase()));
  return knownPeople.value.filter((p) => !taken.has(p.email.toLowerCase()) && `${p.name} ${p.email}`.toLowerCase().includes(q)).slice(0, 6);
});
function add(k: Field, list: MailPerson[]) {
  f[k].push(...list);
  typed[k] = "";
  pick.value = 0;
  edited.value = true;
  error.value = "";
}
function commit(k: Field) {
  if (typed[k].trim()) add(k, parsePeople(typed[k]));
}
function onKey(e: KeyboardEvent, k: Field) {
  if (hints.value.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    pick.value = (pick.value + (e.key === "ArrowDown" ? 1 : hints.value.length - 1)) % hints.value.length;
  } else if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "," || e.key === ";" || (e.key === "Tab" && typed[k].trim())) {
    if (e.key === "Enter" || e.key === "Tab" || typed[k].trim()) e.preventDefault();
    // Полный адрес важнее подсказки: человек уже всё написал сам.
    if (hints.value.length && !validEmail(typed[k].trim())) add(k, [hints.value[pick.value]]);
    else commit(k);
  } else if (e.key === "Backspace" && !typed[k] && f[k].length) {
    f[k].pop();
    edited.value = true;
  }
}
function onBlur(k: Field) {
  commit(k);
  if (active.value === k) active.value = null;
}

// --- текст
function format(cmd: string) {
  textEl.value?.focus();
  document.execCommand(cmd);
  edited.value = true;
}
function onPaste(e: ClipboardEvent) {
  // Чужая разметка из буфера ломает письмо — вставляем текстом.
  e.preventDefault();
  document.execCommand("insertText", false, e.clipboardData?.getData("text/plain") ?? "");
}

// --- вложения
const commits = ref<{ repo: string; path: string; list: CommitInfo[] }[]>([]);
const attachMenu = ref(false);
async function toggleAttach() {
  attachMenu.value = !attachMenu.value;
  if (!attachMenu.value || commits.value.length) return;
  const last = localStorage.getItem("gitstream:last-repo-path");
  const repos = treeRepos(localStorage.getItem("gitstream:repo-tree")).filter((r) => r.path === last);
  commits.value = await Promise.all(repos.map(async (r) => ({
    repo: r.name, path: r.path,
    list: (await invoke<CommitInfo[]>("get_log", { repoPath: r.path, limit: 12 }, { silent: true }).catch(() => [])).filter((c) => c.parents.length < 2).slice(0, 6),
  })));
}
async function attachFiles() {
  attachMenu.value = false;
  const got = await open({ multiple: true }).catch(() => null);
  if (!got) return;
  for (const p of Array.isArray(got) ? got : [got]) if (!f.files.includes(p)) f.files.push(p);
  edited.value = true;
}
async function attachCommit(path: string, c: CommitInfo) {
  attachMenu.value = false;
  try {
    f.files.push(await invoke<string>("mail_format_patch", { repoPath: path, oid: c.oid }));
    edited.value = true;
  } catch (e) {
    fail(t.value.failed.file, e);
  }
}
const base = (p: string) => p.split(/[\\/]/).pop() ?? p;

// --- отправка
function letter(): MailOutgoing {
  const d = props.draft;
  const html = `${textEl.value?.innerHTML ?? ""}${d.quote}`;
  const q = document.createElement("div");
  q.innerHTML = d.quote.replace(/<(br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, "$&\n");
  const quote = (q.textContent ?? "").trim();
  const text = (textEl.value?.innerText ?? "").trim() + (quote ? `\n\n${quote.split("\n").map((l, i) => (i ? `> ${l}` : l)).join("\n")}` : "");
  return { account: f.account, to: f.to, cc: f.cc, bcc: f.bcc, subject: f.subject.trim(), text, html, in_reply_to: d.inReplyTo, references: d.references, files: f.files, attached: f.attached };
}
let interrupted: Compose | undefined;
function snapshot(): Compose {
  return { ...props.draft, ...f, html: textEl.value?.innerHTML ?? "" };
}
async function run(work: () => Promise<void>, title: string) {
  busy.value = true;
  error.value = detail.value = "";
  try {
    await work();
  } catch (e) {
    if (interrupted) {
      recoverCompose(interrupted);
      fail(title, e);
      return;
    }
    const err = mailError(e);
    error.value = `${title}. ${explain(err)}`;
    detail.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function doSend() {
  if (busy.value || (templates.value && pendingTemplate.value)) return;
  fields.value.forEach(commit);
  const all = [...f.to, ...f.cc, ...f.bcc];
  const bad = all.find((p) => !validEmail(p.email));
  if (!all.length || bad) {
    error.value = bad ? t.value.badAddress.replace("{email}", bad.email) : t.value.needRecipient;
    inputs.to?.focus();
    return;
  }
  const due = schedule.value ? Date.parse(when.value) : 0;
  if (schedule.value && !(due > Date.now())) { error.value = t.value.work.future; return; }
  await run(async () => { await send(letter(), props.draft, due); closed = true; if (compose.value?.id === props.draft.id) compose.value = null; }, t.value.failed.send);
}
/** Закрывает редактор; написанное уходит в черновики. */
async function leave(explicit = false) {
  if (busy.value) return;
  fields.value.forEach(commit);
  if (!edited.value && (!explicit || props.draft.draft)) {
    if (compose.value?.id === props.draft.id) compose.value = null;
    return;
  }
  await run(async () => {
    await saveDraft(letter(), props.draft);
    closed = true;
    if (compose.value?.id === props.draft.id) compose.value = null;
  }, t.value.failed.draft);
}
function focusStart() {
  const editor = textEl.value;
  if (!editor) return;
  editor.focus();
  getSelection()?.collapse(editor.firstChild ?? editor, 0);
}
function clickBlank() {
  // Щелчок по свободному месту в новом письме ставит каретку над подписью.
  if (!props.draft.draft && !props.draft.restored && textEl.value?.innerHTML === props.draft.html) focusStart();
}
const onLeave = () => void leave();
onMounted(async () => {
  window.addEventListener("gitstream:mail-compose-close", onLeave);
  textEl.value!.innerHTML = props.draft.html;
  await nextTick();
  if (!f.to.length) inputs.to?.focus();
  else focusStart();
});
onBeforeUnmount(() => {
  window.removeEventListener("gitstream:mail-compose-close", onLeave);
  // Раздел закрыли или начали другое письмо, а это не отправлено: сохраняем в черновики.
  // Не вышло — открываем редактор снова с тем же текстом.
  if (busy.value && !closed) interrupted = snapshot();
  if (closed || busy.value || !edited.value) {
    if (compose.value?.id === props.draft.id) compose.value = null;
    return;
  }
  const l = letter();
  const saved = snapshot();
  if (compose.value?.id === props.draft.id) compose.value = null;
  saveDraft(l, props.draft).catch((e) => {
    fail(t.value.failed.draft, e);
    recoverCompose(saved);
  });
});
</script>

<template>
  <section class="mail-composer" :aria-label="t.newLetter" @keydown.ctrl.enter.prevent="doSend" @keydown.meta.enter.prevent="doSend">
    <div class="mail-field">
      <span class="mail-label">{{ t.from }}</span><span class="mail-dot" :style="{ background: laneColor(f.account) }" />
      <select v-model="f.account" class="mail-from" @change="edited = true" :aria-label="t.from" :disabled="!!draft.inReplyTo"><option v-for="a in accounts" :key="a.id" :value="a.id">{{ a.name }}, {{ a.email }}</option></select>
    </div>
    <div v-for="k in fields" :key="k" class="mail-field">
      <span class="mail-label">{{ label(k) }}</span>
      <div class="mail-chips" @click.self="inputs[k]?.focus()">
        <span v-for="(p, i) in f[k]" :key="p.email + i" class="mail-pchip" :class="{ bad: !validEmail(p.email) }"><span class="mail-ell" :title="p.email">{{ p.name || p.email }}</span><button v-tooltip="t.removePerson.replace('{name}', p.name || p.email)" :aria-label="t.removePerson.replace('{name}', p.name || p.email)" @click="f[k].splice(i, 1); edited = true"><MailIcon name="x" :size="10" /></button></span>
        <span class="mail-ac">
          <input :ref="(e) => setInput(k, e)" v-model="typed[k]" :aria-label="label(k)" :placeholder="f[k].length ? '' : t.personHint" spellcheck="false" autocomplete="off" @focus="active = k; pick = 0" @blur="onBlur(k)" @keydown="onKey($event, k)">
          <span v-if="active === k && hints.length" class="mail-hints" role="listbox"><button v-for="(p, i) in hints" :key="p.email" role="option" v-tooltip="p.email" :aria-selected="i === pick" :class="{ on: i === pick }" @mousedown.prevent="add(k, [p])"><b class="mail-ell">{{ p.name || p.email }}</b><span class="mail-dim mail-ell">{{ p.email }}</span></button></span>
        </span>
      </div>
      <button v-if="k === 'to' && !showCc" class="toolbar-btn small" v-tooltip="t.cc + ' / ' + t.bcc" @click="showCc = true">{{ t.cc }}</button>
    </div>
    <div class="mail-field"><span class="mail-label">{{ t.subject }}</span><input v-model="f.subject" class="mail-subject-input" :aria-label="t.subject" @input="edited = true"></div>
    <div class="mail-format">
      <button class="toolbar-btn icon-only small" v-tooltip="t.bold" :aria-label="t.bold" @mousedown.prevent @click="format('bold')"><b>B</b></button>
      <button class="toolbar-btn icon-only small" v-tooltip="t.italic" :aria-label="t.italic" @mousedown.prevent @click="format('italic')"><i>I</i></button>
      <button class="toolbar-btn icon-only small" v-tooltip="t.list" :aria-label="t.list" @mousedown.prevent @click="format('insertUnorderedList')"><MailIcon name="list" /></button>
      <span class="mail-sep" />
      <span class="mail-attach">
        <button class="toolbar-btn small" v-tooltip="t.attach" :aria-label="t.attach" :aria-expanded="attachMenu" @click="toggleAttach"><MailIcon name="clip" /><span>{{ t.attach }}</span></button>
        <span v-if="attachMenu" class="mail-hints wide" @mouseleave="attachMenu = false">
          <button v-tooltip="t.attach + ' · ' + t.attachFile" @click="attachFiles"><b>{{ t.attachFile }}</b></button>
          <template v-for="r in commits" :key="r.path"><span class="mail-hints-head">{{ t.attachCommit.replace("{name}", r.repo) }}</span><button v-for="c in r.list" :key="c.oid" v-tooltip="t.attachCommit.replace('{name}', c.short_oid)" @click="attachCommit(r.path, c)"><span class="mail-mono">{{ c.short_oid }}</span><span class="mail-ell">{{ c.message.split("\n", 1)[0] }}</span></button></template>
        </span>
      </span>
      <button class="toolbar-btn small" v-tooltip="t.work.templates" :aria-pressed="templates" @click="templates = !templates; attachMenu = false"><MailIcon name="drafts" />{{ t.work.templates }}</button>
      <button class="toolbar-btn small" v-tooltip="t.work.sendLater" :aria-label="t.work.sendLater" :aria-pressed="schedule" @click="schedule = !schedule; error = ''"><MailIcon name="bell" :fill="schedule" /></button>
    </div>
    <form v-if="templates && pendingTemplate" class="mail-template-list" @submit.prevent="fillTemplate" @keydown.stop>
      <b>{{ t.work.templateFields }}</b>
      <label v-for="slot in pendingTemplate.slots" :key="slot.name" class="mail-line">
        <span>{{ slot.name }}</span><input v-model="slot.value" class="form-input mail-grow" required>
      </label>
      <div class="mail-line">
        <button type="button" class="toolbar-btn small" v-tooltip="t.cancel" @click="pendingTemplate = undefined">{{ t.cancel }}</button>
        <button class="toolbar-btn small" :disabled="pendingTemplate.slots.some(s => !s.value.trim())" v-tooltip="t.work.insert">{{ t.work.insert }}</button>
      </div>
    </form>
    <div v-else-if="templates" class="mail-template-list">
      <div v-for="(v,i) in tools.templates" :key="i" class="mail-line">
        <button class="toolbar-btn small mail-ell" v-tooltip="t.work.insert + ' · ' + v.name" @mousedown.prevent @click="chooseTemplate(v.text, v.subject)">{{ v.name }}</button>
        <span class="mail-grow mail-dim mail-ell">{{ v.text }}</span>
        <button class="toolbar-btn small" v-tooltip="t.work.remove" :aria-label="t.work.remove" @click="tools.templates.splice(i, 1)"><MailIcon name="x" /></button>
      </div>
      <span class="mail-dim">{{ t.work.fieldsHint }}</span>
      <div class="mail-line">
        <input v-model="templateName" class="form-input mail-grow" :aria-label="t.work.templateName" :placeholder="t.work.templateName" maxlength="70" @keydown.enter.exact.prevent="saveTemplate">
        <button class="toolbar-btn small" :disabled="!templateName.trim()" v-tooltip="t.work.saveTemplate" @click="saveTemplate"><MailIcon name="plus" />{{ t.save }}</button>
      </div>
    </div>
    <div ref="textEl" class="mail-editor" contenteditable="true" role="textbox" aria-multiline="true" :aria-label="t.text" @input="edited = true" @click.self="clickBlank" @paste="onPaste" />
    <details v-if="draft.quote" class="mail-quoted"><summary>{{ t.quoteOf }}</summary><MailHtml :html="draft.quote" paper /></details>
    <div v-if="f.files.length || f.attached.length" class="mail-files">
      <span v-for="(file, i) in f.attached" :key="i" class="mail-pchip"><MailIcon name="clip" :size="12" /><span class="mail-ell">{{ file.name }}</span><button v-tooltip="t.removeFile" :aria-label="t.removeFile" @click="f.attached.splice(i, 1); edited = true"><MailIcon name="x" :size="10" /></button></span>
      <span v-for="(p, i) in f.files" :key="p" class="mail-pchip"><MailIcon :name="/\.(patch|diff)$/.test(p) ? 'patch' : 'clip'" :size="12" /><span class="mail-ell" :title="p">{{ base(p) }}</span><button v-tooltip="t.removeFile" :aria-label="t.removeFile" @click="f.files.splice(i, 1); edited = true"><MailIcon name="x" :size="10" /></button></span></div>
    <div v-if="error" class="mail-note bad" role="alert"><MailIcon name="alert" /><div class="mail-grow">{{ error }}<div v-if="detail" class="mail-dim">{{ detail }}</div></div></div>
    <label v-if="schedule" class="mail-schedule">
      <input v-model="when" type="datetime-local" class="form-input" :aria-label="t.work.when">
      <span class="mail-dim">{{ t.work.local }}</span>
    </label>
    <div ref="footer" class="dialog-footer mail-composer-foot">
      <button class="toolbar-btn icon-only" :disabled="busy" v-tooltip="t.discard" :aria-label="t.discard" @click="closed = true; discardCompose(draft)"><MailIcon name="trash" /></button>
      <span class="mail-grow mail-dim mail-mono mail-ell">{{ accountOf(f.account)?.smtp.host }}</span>
      <button class="btn btn-secondary" :disabled="busy" v-tooltip="t.closeSaves" @click="leave(true)">{{ t.saveDraft }}</button>
      <button class="btn btn-primary" :disabled="busy || (templates && !!pendingTemplate)" v-tooltip="(schedule ? t.work.sendLater : t.work.delay) + ' (Ctrl+Enter)'" @click="doSend"><span v-if="busy" class="mail-spin" /><MailIcon v-else name="sent" />{{ busy ? t.sending : schedule ? t.work.sendLater : t.send }}</button>
    </div>
  </section>
</template>

<style scoped>
.mail-format, .mail-schedule { flex-wrap: wrap; }
.mail-schedule { display: flex; padding: 6px 12px; gap: 8px; align-items: center; font-size: var(--font-size-xs); }
.mail-schedule input { width: auto; }
.mail-schedule span { flex: 1 1 140px; }
.mail-template-list { font-size: var(--font-size-xs); max-height: 160px; overflow: auto; padding: 4px 10px; }
.mail-template-list .mail-line { margin-top: 5px; }
.mail-template-list .toolbar-btn { max-width: 50%; }
.mail-format button[aria-pressed=true] { color: var(--accent); background: var(--mail-soft); }
.mail-composer { overflow-y: auto; }
</style>
