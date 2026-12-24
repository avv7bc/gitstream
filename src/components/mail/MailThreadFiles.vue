<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useMail, explain, mailError } from "@/composables/useMail";
import { messageKey, shortDate } from "@/utils/mailThreads";
import type { MailMessage, MailAttachment } from "@/types/mail";
import MailIcon from "./MailIcon.vue";

const props = defineProps<{ letters: MailMessage[] }>();
const emit = defineEmits<{ preview: [m: MailMessage, index: number] }>();
const { loadBody } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);
const files = ref<{ m: MailMessage; file: MailAttachment }[]>([]);
const error = ref("");
const loading = ref(false);
// IMAP может потребовать загрузку письма. Делаем это только по запросу и по одному.
const sources = computed(() => props.letters.filter(m => m.attachments));
watch(() => JSON.stringify(sources.value.map(m => [messageKey(m), m.folder, m.uid])), async (_, __, cleanup) => {
  let live = true;
  cleanup(() => { live = false; });
  files.value = [];
  error.value = "";
  loading.value = true;
  for (const m of sources.value) {
    try {
      const body = await loadBody(m);
      if (!live) return;
      for (const file of body.attachments) files.value.push({ m, file });
    } catch (e) {
      if (!live) return;
      error.value = explain(mailError(e));
    }
  }
  loading.value = false;
}, { immediate: true });
</script>

<template>
  <div class="thread-files" :aria-label="t.work.threadFiles">
    <button v-for="{ m, file } in files" :key="messageKey(m) + ':' + file.index" class="mail-line"
      v-tooltip="t.work.preview + ' · ' + file.name" @click="emit('preview', m, file.index)">
      <MailIcon :name="file.patch ? 'patch' : 'clip'" />
      <span class="mail-ell">{{ file.name }}</span>
      <span class="mail-grow mail-dim mail-ell">{{ m.from.name || m.from.email }}</span>
      <span class="mail-date">{{ shortDate(m.date, locale) }}</span>
    </button>
    <div v-if="error" class="mail-err">{{ error }}</div>
    <span v-if="loading" class="mail-spin" />
    <span v-else-if="!error && !files.length" class="mail-dim">{{ t.work.noItems }}</span>
  </div>
</template>

<style scoped>
.thread-files { flex: 0 0 auto; max-height: 23vh; overflow: auto; padding: 5px 10px; border-bottom: 1px solid var(--border-subtle); }
button { width: 100%; padding: 5px; font-size: var(--font-size-sm); text-align: left; }
button:hover { background: var(--bg-hover); }
</style>
