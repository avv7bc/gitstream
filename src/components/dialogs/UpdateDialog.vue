<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import NoticeDialog from "./NoticeDialog.vue";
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
  <NoticeDialog :title="i18n.update.available + ' (v' + info.version + ')'" @close="emit('dismiss')">
    <template #actions>
      <button class="btn btn-secondary" @click="openUrl(info.release_url)">{{ i18n.update.changelog }}</button>
      <button class="btn btn-primary" @click="download">{{ i18n.update.download }}</button>
      <button class="btn btn-secondary" @click="emit('dismiss')">{{ i18n.update.dismiss }}</button>
    </template>
  </NoticeDialog>
</template>
