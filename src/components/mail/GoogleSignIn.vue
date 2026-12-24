<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "@/composables/useI18n";
import { invoke } from "@/composables/useProgress";
import { explain, mailError } from "@/composables/useMail";
import MailIcon from "./MailIcon.vue";

const props = defineProps<{ email?: string; disabled?: boolean }>();
const emit = defineEmits<{ signedIn: [email: string, flow: string] }>();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail.google);
const waiting = ref(false);
const configure = ref(false);
const error = ref("");
let pending = "";

function cancel() {
  if (pending) void invoke("mail_google_cancel", { flow: pending }, { silent: true }).catch(() => {});
  pending = "";
  waiting.value = false;
}
onBeforeUnmount(cancel);

async function login(importClient = false) {
  if (waiting.value || props.disabled) return;
  error.value = "";
  waiting.value = true;
  const flow = pending = crypto.getRandomValues(new Uint32Array(4)).join("-");
  try {
    const email = await invoke<string>("mail_google_login", { flow, importClient, locale: locale.value }, { silent: true });
    if (pending !== flow) return;
    if (props.email && email.toLowerCase() !== props.email.toLowerCase()) {
      error.value = i18n.value.mail.errors.googleAccount;
      return;
    }
    // Дальше попыткой владеет мастер или окно настроек.
    pending = "";
    emit("signedIn", email, flow);
  } catch (e) {
    if (pending !== flow) return;
    const err = mailError(e);
    if (err.kind === "googleConfig") configure.value = true;
    if (err.kind !== "cancelled" && (err.kind !== "googleConfig" || importClient)) error.value = explain(err);
  } finally {
    if (pending === flow) cancel();
    if (!pending) waiting.value = false;
  }
}
function cloud() {
  void invoke("open_url", { url: "https://console.cloud.google.com/auth/clients" }).catch(() => {});
}
</script>

<template>
  <div class="google-signin">
    <div v-if="waiting" class="mail-line" role="status">
      <span class="mail-spin" /><span class="mail-grow">{{ t.wait }}</span>
      <button type="button" class="btn btn-secondary" v-tooltip="i18n.mail.cancel" @click="cancel">{{ i18n.mail.cancel }}</button>
    </div>
    <template v-else-if="configure">
      <div class="mail-note">{{ t.config }}</div>
      <div class="mail-line">
        <button type="button" class="btn btn-primary" :disabled="disabled" v-tooltip="t.import" @click="login(true)">{{ t.import }}</button>
        <button type="button" class="mail-link" v-tooltip="i18n.mail.preferences.openLink + ' · Google Cloud'" @click="cloud">Google Cloud <MailIcon name="external" :size="12" /></button>
      </div>
    </template>
    <template v-else>
      <p v-if="!email" class="mail-dim">{{ t.hint }}</p>
      <button type="button" data-autofocus class="btn btn-secondary google-login" :disabled="disabled" v-tooltip="t.login" @click="login()">
        <b>G</b>{{ t.login }}<MailIcon name="external" :size="13" />
      </button>
    </template>
    <div v-if="error" class="mail-err" role="alert">{{ error }}</div>
  </div>
</template>

<style scoped>
.google-signin { display: grid; gap: 12px; line-height: 1.5; }
.google-login { width: fit-content; height: 36px; gap: 10px; padding: 0 14px; }
.google-login b { color: var(--accent); font-size: 16px; }
</style>
