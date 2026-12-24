<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { explain, mailError, useMail } from "@/composables/useMail";
import { showMailToast } from "@/composables/useToast";
import { mailIntervals, syncWindows, type MailSchedule } from "@/utils/mailPreferences";
import type { MailAccountView } from "@/types/mail";
import { invoke } from "@/composables/useProgress";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import GoogleSignIn from "./GoogleSignIn.vue";
import MailServers from "./MailServers.vue";

const props = defineProps<{ account: MailAccountView }>();
const emit = defineEmits<{ close: [] }>();
const { prefs, updateAccount, setPassword, reconnectGoogle, removeAccount } = useMail();
const { i18n } = useI18n();
const { dragStyle, onDragStart } = useDraggable();
const a = reactive<MailAccountView>(JSON.parse(JSON.stringify(props.account)));
const schedule = reactive<MailSchedule>({ ...prefs.value.schedules[a.id] });
const days = ref((a.inherit_days ?? a.days === 90) ? 0 : a.days);
const password = ref("");
const busy = ref(false);
const error = ref("");
const first = ref<HTMLInputElement | null>(null);
onMounted(() => first.value?.select());

async function run(work: () => Promise<void>) {
  busy.value = true;
  error.value = "";
  try { await work(); } catch (e) { error.value = `${explain(mailError(e))} ${mailError(e).message}`; } finally { busy.value = false; }
}
async function persist() {
  a.days = days.value || prefs.value.days;
  a.inherit_days = days.value === 0;
  await updateAccount(a);
  prefs.value.schedules[a.id] = { ...schedule };
}
const save = () => run(async () => {
  a.name = a.name.trim() || props.account.name;
  await persist();
  emit("close");
});
const change = () => run(async () => {
  // Серверы могли поменять в этом же окне — пароль проверяется уже на новых.
  await persist();
  await setPassword(a.id, password.value);
  password.value = "";
  showMailToast({ title: i18n.value.mail.passwordUpdated, text: a.name, kind: "success" });
});
const removing = ref(false);
function closeTop() {
  if (removing.value) removing.value = false;
  else if (!busy.value) emit("close");
}
defineExpose({ closeTop });
const reconnect = (_email: string, flow: string) => run(async () => {
  try {
    await reconnectGoogle(a.id, flow);
    a.imap = { ...props.account.imap };
    a.smtp = { ...props.account.smtp };
    a.auth = "google";
    password.value = "";
    showMailToast({ title: i18n.value.mail.google.connected, text: a.email, kind: "success" });
  } finally {
    void invoke("mail_google_cancel", { flow }, { silent: true }).catch(() => {});
  }
});
</script>

<template>
  <div class="modal-overlay" :inert="removing" @mousedown.self="closeTop">
    <form class="modal-dialog mail-account" role="dialog" aria-modal="true" :aria-label="i18n.mail.accountSettingsTitle" :style="dragStyle" @submit.prevent="save">
      <div class="dialog-header" @mousedown="onDragStart"><h3>{{ i18n.mail.accountSettingsTitle }}</h3><span class="mail-dim mail-mono mail-ell" :title="a.email">{{ a.email }}</span></div>
      <div class="dialog-body mail-account-body">
        <label class="mail-form">{{ i18n.mail.name }}<input ref="first" v-model="a.name" class="form-input"></label>
        <label class="mail-form">{{ i18n.mail.senderName }}<input v-model="a.sender" class="form-input"></label>
        <div class="mail-form">{{ i18n.mail.color }}<div class="mail-line"><button v-for="c in 6" :key="c" type="button" class="mail-swatch" :class="{ on: a.color === c }" :style="{ '--c': `var(--lane-${c})` }" :aria-label="`${i18n.mail.color} ${c}`" :aria-pressed="a.color === c" v-tooltip="i18n.mail.color + ' ' + c" @click="a.color = c" /></div></div>
        <div class="schedule">
          <label class="mail-form">{{ i18n.mail.preferences.interval }}
            <select v-model="schedule.minutes" class="form-select">
              <option :value="undefined">{{ i18n.mail.preferences.inherit }} ({{ prefs.minutes }} {{ i18n.settings.minutes }})</option>
              <option :value="0">{{ i18n.mail.preferences.manual }}</option>
              <option v-for="n in mailIntervals" :key="n" :value="n">{{ n }} {{ i18n.settings.minutes }}</option>
            </select>
          </label>
          <label class="mail-form">{{ i18n.mail.keep }}
            <select v-model.number="days" class="form-select">
              <option :value="0">{{ i18n.mail.preferences.inherit }} ({{ i18n.mail[`days${prefs.days}`] }})</option>
              <option v-for="n in syncWindows" :key="n" :value="n">{{ i18n.mail[`days${n}`] }}</option>
            </select>
          </label>
          <label v-for="key in (['startup', 'background'] as const)" :key="key" class="mail-form">{{ i18n.mail.preferences[key] }}
            <select v-model="schedule[key]" class="form-select" :disabled="schedule.minutes === 0">
              <option :value="undefined">{{ i18n.mail.preferences.inherit }}</option>
              <option :value="true">{{ i18n.mail.preferences.on }}</option>
              <option :value="false">{{ i18n.mail.preferences.off }}</option>
            </select>
          </label>
        </div>
        <span v-if="!prefs.auto" class="mail-dim">{{ i18n.mail.preferences.paused }}</span>
        <label class="mail-form">{{ i18n.mail.signature }}<textarea v-model="a.signature" class="form-input" rows="2" /></label>
        <label class="checkbox-label"><input v-model="a.notify" type="checkbox">{{ i18n.mail.notify }}</label>
        <GoogleSignIn v-if="a.provider === 'gmail'" :email="a.email" :disabled="busy" @signed-in="reconnect" />
        <template v-if="a.auth !== 'google'">
          <div class="mail-form">{{ i18n.mail.newPassword }}<div class="mail-line"><input v-model="password" class="form-input mail-grow" type="password" autocomplete="new-password" :aria-label="i18n.mail.newPassword" @keydown.enter.prevent="password && change()"><button type="button" class="btn btn-secondary" :disabled="!password || busy" v-tooltip="i18n.mail.updatePassword" @click="change">{{ i18n.mail.updatePassword }}</button></div></div>
          <MailServers v-model:imap="a.imap" v-model:smtp="a.smtp" />
        </template>
        <div v-if="error" class="mail-err" role="alert">{{ error }}</div>
      </div>
      <div class="dialog-footer">
        <button type="button" class="btn btn-secondary" :disabled="busy" v-tooltip="i18n.mail.removeAccount" @click="removing = true">{{ i18n.mail.removeAccount }}</button>
        <span class="mail-grow" />
        <button type="button" class="btn btn-secondary" :disabled="busy" v-tooltip="i18n.mail.cancel" @click="closeTop">{{ i18n.mail.cancel }}</button><button v-tooltip="i18n.mail.save" type="submit" class="btn btn-primary" :disabled="busy">{{ i18n.mail.save }}</button></div>
    </form>
  </div>
  <ConfirmDialog v-if="removing" danger :message="i18n.mail.removeConfirm.replace('{name}', account.name)"
    :confirm-label="i18n.mail.removeButton" :cancel-label="i18n.mail.cancel" :subtitle="account.email"
    @close="removing = false" @confirm="removing = false; removeAccount(a.id); emit('close')" />
</template>

<style scoped>
.schedule { display: grid; grid-template-columns: repeat(auto-fit, minmax(205px, 1fr)); gap: 12px; }
</style>
