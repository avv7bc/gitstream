<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { explain, mailError, useMail } from "@/composables/useMail";
import { showToast } from "@/composables/useToast";
import type { MailAccountView } from "@/types/mail";
import MailServers from "./MailServers.vue";

const props = defineProps<{ account: MailAccountView }>();
const emit = defineEmits<{ close: []; renamed: [id: string, name: string] }>();
const { updateAccount, setPassword } = useMail();
const { i18n } = useI18n();
const { dragStyle, onDragStart } = useDraggable();
const a = reactive<MailAccountView>(JSON.parse(JSON.stringify(props.account)));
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
const save = () => run(async () => {
  a.name = a.name.trim() || props.account.name;
  await updateAccount(a);
  emit("renamed", a.id, a.name);
  emit("close");
});
const change = () => run(async () => {
  // Серверы могли поменять в этом же окне — пароль проверяется уже на новых.
  await updateAccount(a);
  await setPassword(a.id, password.value);
  password.value = "";
  showToast({ title: i18n.value.mail.passwordUpdated, text: a.name, kind: "success" });
});
</script>

<template>
  <div class="modal-overlay" @mousedown.self="emit('close')">
    <form class="modal-dialog mail-account" role="dialog" :aria-label="i18n.mail.accountSettingsTitle" :style="dragStyle" @submit.prevent="save">
      <div class="dialog-header" @mousedown="onDragStart"><h3>{{ i18n.mail.accountSettingsTitle }}</h3><span class="mail-dim mail-mono">{{ a.email }}</span></div>
      <div class="dialog-body mail-account-body">
        <label class="mail-form">{{ i18n.mail.name }}<input ref="first" v-model="a.name" class="mail-input"></label>
        <label class="mail-form">{{ i18n.mail.senderName }}<input v-model="a.sender" class="mail-input"></label>
        <div class="mail-form">{{ i18n.mail.color }}<div class="mail-line"><button v-for="c in 6" :key="c" type="button" class="mail-swatch" :class="{ on: a.color === c }" :style="{ '--c': `var(--lane-${c})` }" :aria-label="`${i18n.mail.color} ${c}`" :aria-pressed="a.color === c" @click="a.color = c" /></div></div>
        <label class="mail-form">{{ i18n.mail.keep }}<select v-model.number="a.days" class="mail-input"><option :value="30">{{ i18n.mail.days30 }}</option><option :value="90">{{ i18n.mail.days90 }}</option><option :value="365">{{ i18n.mail.days365 }}</option></select></label>
        <label class="mail-form">{{ i18n.mail.signature }}<textarea v-model="a.signature" class="mail-input" rows="2" /></label>
        <label class="checkbox-label"><input v-model="a.notify" type="checkbox">{{ i18n.mail.notify }}</label>
        <div class="mail-form">{{ i18n.mail.newPassword }}<div class="mail-line"><input v-model="password" class="mail-input mail-grow" type="password" autocomplete="new-password" :aria-label="i18n.mail.newPassword" @keydown.enter.prevent="password && change()"><button type="button" class="mail-btn" :disabled="!password || busy" @click="change">{{ i18n.mail.updatePassword }}</button></div></div>
        <MailServers v-model:imap="a.imap" v-model:smtp="a.smtp" />
        <div v-if="error" class="mail-err" role="alert">{{ error }}</div>
      </div>
      <div class="dialog-footer"><button type="button" class="btn btn-secondary" @click="emit('close')">{{ i18n.mail.cancel }}</button><button type="submit" class="btn btn-primary" :disabled="busy">{{ i18n.mail.save }}</button></div>
    </form>
  </div>
</template>
