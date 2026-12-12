<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import ToastCard from "./ToastCard.vue";
import type { UpdateInfo } from "@/types";
import { useI18n } from "@/composables/useI18n";

const props = defineProps<{ info: UpdateInfo }>();
const emit = defineEmits<{ dismiss: [] }>();
const { i18n } = useI18n();

async function openUrl(url: string) {
  try {
    await invoke("open_url", { url });
  } catch {
    // fallback: window.open может не работать в Tauri, но как запасной вариант
    window.open(url, "_blank");
  }
}

async function download() {
  await openUrl(props.info.release_url);
  emit("dismiss");
}
</script>

<template>
  <ToastCard :title="i18n.update.available" icon="download" :close-label="i18n.update.dismiss" @close="emit('dismiss')">
    <p>v{{ info.version }}</p>
    <template #actions>
      <button class="toast-btn" @click="download">{{ i18n.update.download }}</button>
      <button class="toast-btn muted" @click="openUrl(info.release_url)">{{ i18n.update.changelog }}</button>
    </template>
  </ToastCard>
</template>
