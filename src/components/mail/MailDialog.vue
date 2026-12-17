<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { Mail, X } from "@lucide/vue";
import { useDraggable } from "@/composables/useDraggable";
import { mailError, mailLabels as t, type MailNode } from "@/composables/useMail";

const emit = defineEmits<{ close: []; connected: [node: MailNode] }>();
const { dragStyle, onDragStart } = useDraggable();
const input = ref<HTMLInputElement>();
const username = ref("");
const name = ref("");
const host = ref("");
const port = ref(993);
const password = ref("");
const busy = ref(false);
const error = ref("");
const gmail = computed(() => /@(gmail|googlemail)\.com$/i.test(username.value));
const servers: Record<string, string> = {
  "gmail.com": "imap.gmail.com",
  "googlemail.com": "imap.gmail.com",
  "yandex.ru": "imap.yandex.ru",
  "ya.ru": "imap.yandex.ru",
  "mail.ru": "imap.mail.ru",
  "icloud.com": "imap.mail.me.com",
  "yahoo.com": "imap.mail.yahoo.com",
};
let suggested = "";
function suggest() {
  const domain = username.value.split("@")[1]?.toLowerCase();
  if (!host.value || host.value === suggested) {
    suggested = servers[domain] ?? "";
    host.value = suggested;
  }
}
async function submit() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const id = await invoke<string>("mail_connect", {
      credentials: {
        host: host.value,
        port: port.value,
        username: username.value,
        password: host.value === "imap.gmail.com" ? password.value.replaceAll(" ", "") : password.value,
      },
    });
    emit("connected", { type: "email", id, name: name.value || username.value, address: username.value });
  } catch (e) {
    error.value = mailError(e);
  } finally {
    password.value = "";
    busy.value = false;
  }
}
onMounted(() => input.value?.focus());
defineExpose({ busy });
</script>

<template>
  <div class="modal-overlay" @click.self="!busy && emit('close')">
    <form class="modal-dialog mail-dialog" :style="dragStyle" @submit.prevent="submit">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3><Mail :size="16" /> {{ t.account }}</h3>
        <button type="button" class="close-btn" :disabled="busy" @click="emit('close')">
          <X :size="16" />
        </button>
      </div>
      <fieldset class="dialog-body" :disabled="busy">
        <label
          >{{ t.address
          }}<input
            ref="input"
            v-model.trim="username"
            type="email"
            placeholder="name@example.com"
            required
            @blur="suggest"
        /></label>
        <label
          >{{ t.name }}<input v-model.trim="name" :placeholder="username || t.account" maxlength="80"
        /></label>
        <div class="server">
          <label
            >{{ t.server
            }}<input v-model.trim="host" placeholder="imap.example.com" required pattern="[a-zA-Z0-9.\-]+"
          /></label>
          <label
            >{{ t.port }}<input v-model.number="port" type="number" min="1" max="65535" required
          /></label>
        </div>
        <label
          >{{ t.password }}<input v-model="password" type="password" autocomplete="off" required
        /></label>
        <p v-if="gmail">{{ t.gmail }}</p>
        <p>{{ t.secure }}</p>
        <p v-if="error" role="alert">{{ error }}</p>
      </fieldset>
      <div class="dialog-footer">
        <button class="btn btn-secondary" type="button" :disabled="busy" @click="emit('close')">
          {{ t.cancel }}
        </button>
        <button class="btn btn-primary" :disabled="busy">{{ busy ? t.connecting : t.connect }}</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.mail-dialog {
  width: min(440px, 94vw);
}
h3,
.server {
  display: flex;
  align-items: center;
  gap: 10px;
}
fieldset {
  display: grid;
  border: 0;
  gap: 12px;
  font-size: var(--font-size-sm);
}
label {
  display: grid;
  gap: 5px;
  flex: 1;
  min-width: 0;
}
input {
  width: 100%;
  min-width: 0;
}
.server label:last-child {
  flex: 0 0 94px;
}
p {
  line-height: 1.45;
  color: var(--text-secondary);
}
[role="alert"] {
  color: var(--red);
}
</style>
