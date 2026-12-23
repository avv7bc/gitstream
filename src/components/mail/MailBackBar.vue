<script setup lang="ts">
// Над графом, когда в репозиторий пришли из письма.
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "./MailIcon.vue";
const { cameFrom, openMessage } = useMail();
const { i18n } = useI18n();
function back() { const m = cameFrom.value; cameFrom.value = null; if (m) openMessage(m); }
</script>

<template>
  <div v-if="cameFrom" class="mail-back">
    <MailIcon name="mail" /><span class="mail-ell mail-grow">{{ i18n.mail.openedFrom.replace("{name}", cameFrom.from.name || cameFrom.from.email).replace("{subject}", cameFrom.subject) }}</span>
    <button class="btn btn-secondary small" @click="back"><MailIcon name="back" />{{ i18n.mail.backToLetter }}</button><button class="toolbar-btn icon-only small" :title="i18n.mail.hide" :aria-label="i18n.mail.hide" @click="cameFrom = null"><MailIcon name="x" :size="11" /></button>
  </div>
</template>
