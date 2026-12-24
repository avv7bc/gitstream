<script setup lang="ts">
// Подключение почтового ящика.
import { computed, nextTick, onUnmounted, reactive, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { explain, mailError, useMail } from "@/composables/useMail";
import type { MailAccount, MailError } from "@/types/mail";
import { validEmail } from "@/utils/mailThreads";
import { useDraggable } from "@/composables/useDraggable";
import GoogleSignIn from "./GoogleSignIn.vue";
import MailIcon from "./MailIcon.vue";
import MailServers from "./MailServers.vue";
import { isOutlook, providerById, providerFor, PROVIDERS } from "./mailProviders";

const emit = defineEmits<{ close: []; added: [] }>();
const { prefs, accounts, addAccount } = useMail();
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();
const w = computed(() => i18n.value.mail.wizard);

const STEPS = ["provider", "creds", "check", "settings"] as const;
type Step = (typeof STEPS)[number];
const step = ref<Step>("provider");
const s = reactive({ provider: "gmail", email: "", password: "", login: "", imap: { ...PROVIDERS[0].imap }, smtp: { ...PROVIDERS[0].smtp }, advanced: false, name: "", sender: "", color: 1, days: 0, notify: true });
const provider = computed(() => providerById(s.provider));
const errors = reactive<Record<string, string>>({});
const root = ref<HTMLElement | null>(null);
let serversTouched = false;

const viaPassword = ref(false);
const google = computed(() => s.provider === "gmail" && !viaPassword.value);
let flow: string | null = null;
function releaseGoogle() {
  if (flow) void invoke("mail_google_cancel", { flow }, { silent: true }).catch(() => {});
  flow = null;
}
function signedIn(email: string, attempt: string) {
  flow = attempt;
  s.email = email;
  s.login = s.password = "";
  s.imap = { ...provider.value.imap };
  s.smtp = { ...provider.value.smtp };
  void check();
}
function choose(id: string) {
  if (s.provider !== id) {
    viaPassword.value = false;
    s.password = s.login = "";
  }
  s.provider = id;
  const p = providerById(id);
  s.imap = { ...p.imap };
  s.smtp = { ...p.smtp };
  s.advanced = id === "imap";
  serversTouched = false;
  guess();
}
/** Для своего домена серверы чаще всего зовутся imap.домен и smtp.домен. */
function guess() {
  const d = s.email.split("@")[1]?.trim();
  if (s.provider !== "imap" || serversTouched || !d) return;
  s.imap.host = `imap.${d}`;
  s.smtp.host = `smtp.${d}`;
}
function onEmail() {
  delete errors.email;
  const p = providerFor(s.email.trim());
  if (p && p.id !== s.provider) choose(p.id);
  guess();
}
async function go(to: Step) {
  step.value = to;
  await nextTick();
  root.value?.querySelector<HTMLElement>("[data-autofocus], .mail-provider.on")?.focus();
}
void go("provider");

const local = (h: string) => /^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(h.trim());
function validate(): boolean {
  for (const k of Object.keys(errors)) delete errors[k];
  s.email = s.email.trim();
  if (!validEmail(s.email)) errors.email = w.value.emailBad;
  if (!google.value && !s.password) errors.password = w.value.passwordEmpty;
  if (!s.imap.host.trim() || !s.smtp.host.trim()) errors.servers = w.value.hostEmpty;
  else if ([s.imap, s.smtp].some((x) => x.security === "none" && !local(x.host))) errors.servers = w.value.onlyLocal;
  if (errors.servers) s.advanced = true;
  return !Object.keys(errors).length;
}
const account = (): MailAccount => ({
  id: "", auth: google.value ? "google" : "password", name: s.name.trim(), email: s.email, login: s.login.trim(), sender: s.sender.trim(), provider: s.provider, color: s.color,
  imap: { ...s.imap, host: s.imap.host.trim(), port: Number(s.imap.port) || 0 }, smtp: { ...s.smtp, host: s.smtp.host.trim(), port: Number(s.smtp.port) || 0 }, days: s.days || prefs.value.days, inherit_days: !s.days, notify: s.notify, signature: s.sender.trim(),
});

// --- проверка
const CHECKS = ["connect", "login", "folders", "smtp"] as const;
const done = ref(new Map<string, string>());
const failed = ref<{ step: string; error: MailError } | null>(null);
const passed = ref(false);
let run = crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
const unlisten = listen<{ run: number; step: string; detail: string }>("mail_probe", ({ payload: p }) => {
  if (p.run === run) done.value = new Map(done.value).set(p.step, p.step === "folders" ? w.value.foldersFound.replace("{n}", p.detail) : p.detail);
});
async function check() {
  if (!validate()) return;
  const mine = ++run;
  passed.value = false;
  done.value = new Map();
  failed.value = null;
  await go("check");
  try {
    await invoke("mail_probe", { account: account(), password: s.password, flow, run: mine });
    // Последние события могли ещё не дойти — успех команды важнее.
    if (mine === run) for (const c of CHECKS) if (!done.value.has(c)) done.value = new Map(done.value).set(c, "");
    if (mine === run) { passed.value = true; await nextTick(); root.value?.querySelector<HTMLElement>("[data-next]")?.focus(); }
  } catch (e) {
    if (mine === run) failed.value = { step: (e as { step?: string }).step ?? "connect", error: mailError(e) };
  }
}
const stateOf = (c: string, i: number) => (done.value.has(c) ? "ok" : failed.value?.step === c ? "bad" : !failed.value && CHECKS.findIndex((x) => !done.value.has(x)) === i ? "run" : "");

function toSettings() {
  s.name ||= (google.value ? s.email : provider.value.name) || s.email.split("@")[1].split(".")[0].replace(/^./, (c) => c.toUpperCase());
  s.color = [1, 2, 3, 4, 5, 6].find((c) => !accounts.value.some((a) => a.color === c)) ?? 1;
  void go("settings");
}
const saving = ref(false);
async function finish() {
  if (!s.name.trim()) { errors.name = w.value.steps.settings; return; }
  saving.value = true;
  try {
    await addAccount(account(), s.password, flow);
    flow = null;
    emit("added");
  } catch (e) {
    errors.save = `${explain(mailError(e))} ${mailError(e).message}`;
  } finally {
    saving.value = false;
  }
}
function close() { if (!saving.value) emit("close"); }
function next() {
  if (saving.value || (step.value === "creds" && google.value)) return;
  if (step.value === "provider") void go("creds");
  else if (step.value === "creds") void check();
  else if (step.value === "check") { if (failed.value) back(); else if (passed.value) toSettings(); }
  else void finish();
}
function back() {
  if (saving.value) return;
  releaseGoogle();
  run++;
  void go(step.value === "creds" ? "provider" : "creds");
}
const nextLabel = computed(() => (step.value === "creds" ? w.value.check : step.value === "settings" ? w.value.finish : step.value === "check" && failed.value ? w.value.fix : w.value.next));
const title = computed(() => (step.value === "check" && failed.value ? w.value.failed : step.value === "check" && passed.value ? w.value.done : w.value.titles[step.value]));
const openPage = () => provider.value.appPassword && void invoke("open_url", { url: provider.value.appPassword }).catch(() => undefined);
defineExpose({ saving });
onUnmounted(() => { run++; releaseGoogle(); void unlisten.then((f) => f()); });
</script>

<template>
  <div class="modal-overlay" @mousedown.self="close">
    <section ref="root" class="modal-dialog mail-sheet wizard" :style="dragStyle" role="dialog" aria-modal="true" :aria-label="i18n.mail.addTitle" @keydown.esc.stop.prevent="close">
      <div class="dialog-header" @mousedown="onDragStart"><h3>{{ i18n.mail.addTitle }}</h3><button class="close-btn" v-tooltip="`${i18n.mail.close} (Esc)`" :aria-label="i18n.mail.close" @click="close"><MailIcon name="x" :size="16" /></button></div>
      <form class="mail-wizard" novalidate @submit.prevent="next">
        <ol class="mail-steps"><li v-for="(x, i) in STEPS" :key="x" :class="{ on: x === step, done: i < STEPS.indexOf(step) }" :aria-current="x === step ? 'step' : undefined"><i><MailIcon v-if="i < STEPS.indexOf(step)" name="check" :size="11" /><template v-else>{{ i + 1 }}</template></i>{{ w.steps[x] }}</li></ol>
        <div class="mail-wizard-main">
          <div class="dialog-body mail-wizard-body">
            <h2>{{ title }}</h2>

            <div v-if="step === 'provider'" class="mail-providers">
              <button v-for="p in PROVIDERS" :key="p.id" type="button" class="mail-provider" :class="{ on: s.provider === p.id }" :aria-pressed="s.provider === p.id" v-tooltip="p.name || w.other" @click="choose(p.id)" @dblclick="next"><span class="mail-glyph" :style="{ background: p.color }"><MailIcon v-if="p.id === 'imap'" name="server" :size="17" /><template v-else>{{ p.glyph }}</template></span><span><b>{{ p.name || w.other }}</b><span class="mail-dim">{{ p.id === 'gmail' ? i18n.mail.google.login : p.appPassword ? w.appPassword : w.loginAndPassword }}</span></span></button>
            </div>

            <template v-else-if="step === 'creds'">
              <div class="mail-line"><span class="mail-glyph small" :style="{ background: provider.color }"><MailIcon v-if="provider.id === 'imap'" name="server" :size="13" /><template v-else>{{ provider.glyph }}</template></span><b>{{ provider.name || w.other }}</b><button type="button" class="mail-link" v-tooltip="w.back" @click="back">{{ w.change }}</button></div>
              <template v-if="google">
                <GoogleSignIn @signed-in="signedIn" />
                <button type="button" class="mail-link mail-line" v-tooltip="i18n.mail.google.usePassword" @click="viaPassword = true">{{ i18n.mail.google.usePassword }}</button>
              </template>
              <template v-else>
                <button v-if="s.provider === 'gmail'" type="button" class="mail-link mail-line" v-tooltip="i18n.mail.google.login" @click="viaPassword = false">{{ i18n.mail.google.login }}</button>
                <label class="mail-form">{{ w.email }}<input v-model="s.email" data-autofocus class="form-input" :class="{ bad: errors.email }" type="email" autocomplete="off" spellcheck="false" :aria-invalid="!!errors.email" @input="onEmail"><span v-if="errors.email" class="mail-err">{{ errors.email }}</span></label>
                <div v-if="isOutlook(s.email)" class="mail-note bad"><MailIcon name="alert" /><span>{{ w.outlook }}</span></div>
                <label class="mail-form">{{ provider.appPassword ? w.appPassword : w.password }}<input v-model="s.password" class="form-input" :class="{ bad: errors.password }" type="password" autocomplete="new-password" :aria-invalid="!!errors.password" @input="delete errors.password"><span v-if="errors.password" class="mail-err">{{ errors.password }}</span></label>
                <div v-if="provider.appPassword" class="mail-dim">{{ w.appPasswordHint }}{{ provider.enableImap ? w.imapHint : "" }} <button type="button" class="mail-link" v-tooltip="w.createPassword" @click="openPage">{{ w.createPassword }}</button></div>
                <button type="button" class="mail-link mail-line" :aria-expanded="s.advanced" v-tooltip="w.servers" @click="s.advanced = !s.advanced"><MailIcon :name="s.advanced ? 'down' : 'right'" :size="11" />{{ w.servers }}</button>
                <template v-if="s.advanced"><MailServers v-model:imap="s.imap" v-model:smtp="s.smtp" @touched="serversTouched = true; delete errors.servers" /><span v-if="errors.servers" class="mail-err">{{ errors.servers }}</span><label class="mail-form">{{ w.login }}<input v-model="s.login" class="form-input" autocomplete="off" spellcheck="false" :placeholder="s.email"></label></template>
              </template>
            </template>

            <template v-else-if="step === 'check'">
              <div v-if="google" class="mail-line"><MailIcon name="mail" />{{ s.email }}</div>
              <ul class="mail-checks" aria-live="polite"><li v-for="(c, i) in CHECKS" :key="c" :class="stateOf(c, i)"><MailIcon v-if="stateOf(c, i) === 'ok'" name="check" /><MailIcon v-else-if="stateOf(c, i) === 'bad'" name="x" /><span v-else-if="stateOf(c, i) === 'run'" class="mail-spin" /><i v-else /><span>{{ w.checks[c] }}</span><span class="mail-dim mail-mono mail-ell">{{ done.get(c) }}</span></li></ul>
              <div v-if="failed" class="mail-note bad" role="alert"><MailIcon name="alert" /><div class="mail-grow"><b>{{ google && failed.error.kind === 'auth' ? i18n.mail.errors.oauth : explain(failed.error) }}</b><div v-if="!google && failed.error.kind === 'auth' && provider.appPassword">{{ w.appPasswordHint }}{{ provider.enableImap ? w.imapHint : "" }}</div><div class="mail-dim mail-mono">{{ failed.error.message }}</div></div></div>
            </template>

            <template v-else>
              <label class="mail-form">{{ i18n.mail.name }}<input v-model="s.name" data-autofocus class="form-input" :class="{ bad: errors.name }" @input="delete errors.name"></label>
              <label class="mail-form">{{ i18n.mail.senderName }}<input v-model="s.sender" class="form-input"></label>
              <div class="mail-form">{{ i18n.mail.color }}<div class="mail-line"><button v-for="c in 6" :key="c" type="button" class="mail-swatch" :class="{ on: s.color === c }" :style="{ '--c': `var(--lane-${c})` }" :aria-label="`${i18n.mail.color} ${c}`" :aria-pressed="s.color === c" v-tooltip="i18n.mail.color + ' ' + c" @click="s.color = c" /></div></div>
              <label class="mail-form">{{ i18n.mail.keep }}<select v-model.number="s.days" class="form-select"><option :value="0">{{ i18n.mail.preferences.inherit }} ({{ i18n.mail[`days${prefs.days}`] }})</option><option :value="30">{{ i18n.mail.days30 }}</option><option :value="90">{{ i18n.mail.days90 }}</option><option :value="365">{{ i18n.mail.days365 }}</option></select></label>
              <label class="checkbox-label"><input v-model="s.notify" type="checkbox">{{ i18n.mail.notify }}</label>
              <span v-if="errors.save" class="mail-err" role="alert">{{ errors.save }}</span>
            </template>
          </div>
          <div class="dialog-footer mail-wizard-foot"><span class="mail-grow mail-dim mail-mono mail-ell">{{ step === "provider" ? "" : s.imap.host && `${s.imap.host}:${s.imap.port}` }}</span><button v-if="step !== 'provider'" type="button" class="btn btn-secondary" :disabled="saving" v-tooltip="w.back" @click="back">{{ w.back }}</button><button v-if="step !== 'creds' || !google" v-tooltip="nextLabel" type="submit" data-next class="btn btn-primary" :disabled="saving || (step === 'check' && !failed && !passed)">{{ nextLabel }}</button></div>
        </div>
      </form>
    </section>
  </div>
</template>
