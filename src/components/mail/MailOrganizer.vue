<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useMail } from "@/composables/useMail";
import { localDate, matchesRule, reminderTarget, type MailRule, type ToolTab } from "@/composables/mailTools";
import { useI18n } from "@/composables/useI18n";
import { messageKey, validEmail } from "@/utils/mailThreads";
import MailIcon from "./MailIcon.vue";

const emit = defineEmits<{ close: [] }>();
const { accountFilter, accounts, accountOf, folder, query, smart, openSmart, selectedThread, tools, organizer,
  threads, messages, openMessage, outbox, compose, cancelSend } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);
const w = computed(() => t.value.work);
const tabs: ToolTab[] = ["smart", "rules", "reminders", "outbox"];
const dialog = ref<HTMLElement>();
onMounted(() => dialog.value?.focus());
const id = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
const name = ref(query.value.trim());
const current = computed(() => reminderTarget.value ?? selectedThread.value?.last);
const now = () => localDate(Date.now() + 3600000);
const when = ref(now());
const ifUnanswered = ref(false);
const snooze = ref(false);
const canSnooze = computed(() => {
  const m = current.value;
  return m?.role === "inbox" && threads.value.some(t => messageKey(t.last) === messageKey(m));
});
const date = (ms: number) => new Date(ms).toLocaleString(locale.value, { dateStyle: "medium", timeStyle: "short" });
const currentFolder = computed(() => typeof folder.value === "string" ? t.value.folders[folder.value] : folder.value.path);
function saveView() {
  if (!name.value.trim()) return;
  tools.value.smart.push({ id: id(), name: name.value.trim(), folder: folder.value, query: query.value,
    filters: [...smart.value], accounts: accountFilter.value ? [...accountFilter.value] : null });
  emit("close");
}

const sender = organizer.value === "rules" ? reminderTarget.value?.from : undefined;
const rule = reactive<MailRule>({ id: "", name: sender?.name || sender?.email || "", from: sender?.email ?? "", subject: "", enabled: true, action: "star",
  account: current.value?.account ?? accountFilter.value?.values().next().value ?? accounts.value[0]?.id ?? "" });
const folders = computed(() => accountOf(rule.account)?.folders.filter(f => f.role === "custom") ?? []);
const actions = computed(() => [
  { id: "star", name: t.value.star }, { id: "read", name: t.value.markRead }, { id: "archive", name: t.value.toArchive },
  ...folders.value.map(f => ({ id: "folder:" + f.path, name: t.value.move + " · " + f.name })),
]);
const examples = computed(() => messages.value.filter(m => matchesRule(rule, m)));
const validRule = computed(() => rule.name && rule.account && (rule.subject || rule.from) && (!rule.from || validEmail(rule.from)));
function addRule() {
  if (!validRule.value) return;
  tools.value.rules.push({ ...rule, id: id() });
  rule.name = rule.subject = rule.from = "";
}
const due = computed(() => Date.parse(when.value));
function remind() {
  const m = current.value;
  if (!m || !(due.value > Date.now())) return;
  const key = messageKey(m);
  tools.value.reminders = tools.value.reminders.filter(r => r.key !== key);
  tools.value.reminders.push({ key, account: m.account, subject: m.subject, due: due.value, notified: false,
    ifUnanswered: !!m.message_id && ifUnanswered.value, snooze: canSnooze.value && snooze.value });
  tools.value.reminders.sort((a,b) => a.due - b.due);
  emit("close");
}
const find = (key: string) => messages.value.find(m => messageKey(m) === key);
function visit(key: string) {
  const m = find(key);
  if (m) {
    const reminder = tools.value.reminders.find(r => r.key === key);
    if (reminder) reminder.snooze = false;
    openMessage(m);
    emit("close");
  }
}
</script>

<template>
  <div class="modal-overlay" @mousedown.self="emit('close')">
    <section ref="dialog" class="modal-dialog mail-organizer mail-form" tabindex="-1" role="dialog" aria-modal="true" :aria-label="w.organize">
      <div class="dialog-header">
        <h3>{{ w.organize }}</h3>
        <button class="close-btn" v-tooltip="t.close" :aria-label="t.close" @click="emit('close')"><MailIcon name="x" /></button>
      </div>
      <div class="dialog-body">
        <nav class="mail-seg">
          <button v-for="tab in tabs" :key="tab" :class="{ on: organizer === tab }" :aria-pressed="organizer === tab" v-tooltip="w[tab]" @click="organizer = tab">{{ w[tab] }}</button>
        </nav>
        <template v-if="organizer === 'smart'">
          <p>{{ w.smartHint }}</p>
          <div class="mail-dim summary">{{ [accountFilter ? [...accountFilter].map(a => accountOf(a)?.name).join(', ') : t.allInboxes, currentFolder, ...[...smart].map(k => t.smart[k]), query].filter(Boolean).join(" · ") }}</div>
          <form class="mail-line" @submit.prevent="saveView">
            <input v-model="name" class="form-input mail-grow" :aria-label="w.name" :placeholder="w.name" maxlength="90">
            <button class="btn btn-primary" :disabled="!name.trim()" v-tooltip="w.create">{{ w.create }}</button>
          </form>
          <div v-for="(v, i) in tools.smart" :key="v.id" class="entry mail-line">
            <button class="mail-link mail-ell" v-tooltip="v.query || v.name" @click="openSmart(v); emit('close')">{{ v.name }}</button>
            <span class="mail-grow mail-dim mail-ell">{{ v.query }}</span>
            <button class="toolbar-btn" v-tooltip="w.remove" @click="tools.smart.splice(i, 1)">{{ w.remove }}</button>
          </div>
        </template>
        <template v-if="organizer === 'rules'">
          <p>{{ w.rulesHint }}</p>
          <form class="rule" @submit.prevent="addRule">
            <input v-model.trim="rule.name" class="form-input" :placeholder="w.name" :aria-label="w.name" maxlength="90">
            <select v-model="rule.account" class="form-select" :aria-label="t.filterAccounts" @change="rule.action = 'star'"><option v-for="a in accounts" :key="a.id" :value="a.id">{{ a.name }}</option></select>
            <input v-model.trim="rule.from" type="email" class="form-input" :placeholder="w.sender" :aria-label="w.sender">
            <input v-model.trim="rule.subject" class="form-input" :placeholder="w.subject" :aria-label="w.subject">
            <select v-model="rule.action" class="form-select" :aria-label="w.rules"><option v-for="a in actions" :key="a.id" :value="a.id">{{ a.name }}</option></select>
            <button class="btn btn-primary" :disabled="!validRule" v-tooltip="w.newRule">{{ w.newRule }}</button>
          </form>
          <div class="mail-dim">{{ w.matches }} · {{ examples.length }}
            <div v-for="m in examples.slice(0, 3)" :key="m.uid" class="mail-ell">{{ m.subject }}</div>
          </div>
          <div v-for="(r, i) in tools.rules" :key="r.id" class="entry mail-line">
            <input v-model="r.enabled" type="checkbox" v-tooltip="w.active" :aria-label="w.active">
            <div class="mail-grow"><b>{{ r.name }} · {{ accountOf(r.account)?.name }}</b>
              <div class="mail-dim summary">{{ [r.from, r.subject, r.action.startsWith('folder:') ? r.action.slice(7) : actions.find(a => a.id === r.action)?.name].filter(Boolean).join(' · ') }}</div></div>
            <button class="toolbar-btn" v-tooltip="w.remove" @click="tools.rules.splice(i, 1)">{{ w.remove }}</button>
          </div>
        </template>
        <template v-if="organizer === 'reminders'">
          <p>{{ w.local }}</p>
          <template v-if="current">
            <b class="mail-ell">{{ current.subject || t.noSubject }}</b>
            <label v-if="current.message_id" class="mail-line"><input v-model="ifUnanswered" type="checkbox">{{ w.ifUnanswered }}</label>
            <label v-if="canSnooze" class="mail-line"><input v-model="snooze" type="checkbox">{{ w.snooze }}</label>
            <form class="mail-line" @submit.prevent="remind">
              <input v-model="when" type="datetime-local" class="form-input mail-grow" :aria-label="w.when">
              <button class="btn btn-primary" :disabled="!(due > Date.now())" v-tooltip="w.remind">{{ w.remind }}</button>
            </form>
          </template>
          <span v-else class="mail-dim">{{ t.pickLetter }}</span>
          <div v-for="(r, i) in tools.reminders" :key="r.key" class="entry mail-line">
            <div class="mail-grow">
              <button class="mail-link mail-ell" :disabled="!find(r.key)" v-tooltip="r.subject || t.noSubject" @click="visit(r.key)">{{ r.subject || t.noSubject }}</button>
              <div :class="r.notified ? 'mail-starred' : 'mail-dim'">{{ accountOf(r.account)?.name }} · {{ date(r.due) }}
                <span v-if="r.snooze && !r.notified"> · {{ w.snoozed }}</span>
                <span v-if="r.ifUnanswered"> · {{ w.ifUnanswered }}</span>
              </div>
            </div>
            <button class="toolbar-btn" v-tooltip="w.remove" @click="tools.reminders.splice(i,1)">{{ w.remove }}</button>
          </div>
        </template>
        <template v-if="organizer === 'outbox'">
          <p>{{ w.local }}</p>
          <span v-if="!outbox.length" class="mail-dim">{{ w.noItems }}</span>
          <div v-for="item in outbox" :key="item.id" class="entry mail-line">
            <div class="mail-grow">
              <div class="mail-ell">{{ item.subject || t.noSubject }}</div>
              <div class="mail-dim">{{ accountOf(item.account)?.name }} · {{ date(item.due) }}</div>
              <div v-if="item.status === 'paused'" class="mail-dim">{{ w.paused }}</div>
              <div v-if="item.status === 'failed'" class="mail-err">{{ w.uncertain }}</div>
            </div>
            <button v-if="compose && item.status === 'waiting'" class="btn btn-secondary" v-tooltip="w.pause" @click="cancelSend(item)">{{ w.cancelSend }}</button>
            <button v-else class="btn btn-secondary" :disabled="item.status === 'sending' || !!compose" v-tooltip="compose ? w.busy : w.cancelEdit" @click="cancelSend(item)">{{ item.status === 'sending' ? t.sending : item.status === 'waiting' ? w.cancelEdit : t.open }}</button>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.mail-organizer { width: min(590px, 94vw); max-height: 88vh; font-size: var(--font-size-sm); color: var(--text-primary); }
.dialog-body { display: flex; flex-direction: column; gap: 12px; overflow-y: auto; }
.dialog-body > * { flex-shrink: 0; }
.mail-seg { flex-wrap: wrap; }
.mail-seg button { flex: 1 0 auto; padding: 6px 8px; font-size: inherit; }
.rule { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.entry { padding-top: 9px; border-top: 1px solid var(--border-subtle); }
.summary { overflow-wrap: anywhere; }
.mail-link { max-width: 100%; }
p { margin: 0; line-height: 1.5; }
</style>
