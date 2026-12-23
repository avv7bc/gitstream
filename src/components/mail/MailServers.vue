<script setup lang="ts">
import { useI18n } from "@/composables/useI18n";
import type { MailServer } from "@/types/mail";
const imap = defineModel<MailServer>("imap", { required: true });
const smtp = defineModel<MailServer>("smtp", { required: true });
const emit = defineEmits<{ touched: [] }>();
const { i18n } = useI18n();
</script>

<template>
  <div class="mail-servers">
    <span /><span>{{ i18n.mail.wizard.host }}</span><span>{{ i18n.mail.wizard.port }}</span><span>{{ i18n.mail.wizard.encryption }}</span>
    <template v-for="x in [{ k: 'imap', v: imap, l: i18n.mail.wizard.incoming }, { k: 'smtp', v: smtp, l: i18n.mail.wizard.outgoing }]" :key="x.k">
      <span>{{ x.l }}</span>
      <input v-model="x.v.host" class="form-input" :aria-label="`${x.l}: ${i18n.mail.wizard.host}`" spellcheck="false" autocomplete="off" @input="emit('touched')">
      <input v-model.number="x.v.port" class="form-input" type="number" min="1" max="65535" :aria-label="`${x.l}: ${i18n.mail.wizard.port}`" @input="emit('touched')">
      <select v-model="x.v.security" class="form-select" :aria-label="`${x.l}: ${i18n.mail.wizard.encryption}`" @change="emit('touched')"><option value="tls">TLS</option><option value="starttls">STARTTLS</option><option value="none">{{ i18n.mail.wizard.noEncryption }}</option></select>
    </template>
  </div>
</template>
