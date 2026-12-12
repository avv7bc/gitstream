<script setup lang="ts">
import { computed } from "vue";
import { invoke } from "@tauri-apps/api/core";
import ToastCard from "./ToastCard.vue";
import type { UpdateInfo } from "@/types";
import { useI18n } from "@/composables/useI18n";
import { useUpdate } from "@/composables/useUpdate";
import { repoNetworkOps } from "@/composables/useProgress";

const props = defineProps<{ info: UpdateInfo }>();
const emit = defineEmits<{ dismiss: [] }>();
const { i18n } = useI18n();
const { updateStage, updateError, installUpdate, restartToUpdate } = useUpdate();

// Не перезапускаем посреди push/pull/fetch — операция оборвётся.
const networkBusy = computed(() => repoNetworkOps.value.size > 0);

const title = computed(() => {
  switch (updateStage.value) {
    case "ready":
    case "installing":
      return i18n.value.update.downloaded;
    case "installed":
      return props.info.install_kind === "appimage" ? i18n.value.update.downloaded : i18n.value.update.installed;
    default:
      return i18n.value.update.available;
  }
});

const text = computed(() => {
  const u = i18n.value.update;
  switch (updateStage.value) {
    case "ready": return u.readyToInstall;
    case "installing": return u.installing;
    case "installed": return props.info.install_kind === "appimage" ? u.appliedOnRestart : u.restartToFinish;
    default: return "";
  }
});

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
  <ToastCard
    :title="title"
    icon="download"
    :kind="updateStage === 'installed' ? 'success' : 'info'"
    :busy="updateStage === 'installing'"
    :close-label="i18n.update.dismiss"
    @close="emit('dismiss')"
  >
    <p>v{{ info.version }}<template v-if="text"> — {{ text }}</template></p>
    <p v-if="updateError" class="update-error">{{ updateError }}</p>
    <p v-if="updateStage === 'installed' && networkBusy" class="update-hint">{{ i18n.update.waitNetwork }}</p>
    <template #actions>
      <template v-if="updateStage === 'available'">
        <button class="toast-btn" @click="download">{{ i18n.update.download }}</button>
      </template>
      <template v-else-if="updateStage === 'ready' || updateStage === 'installing'">
        <button class="toast-btn" :disabled="updateStage === 'installing'" @click="installUpdate">{{ i18n.update.install }}</button>
      </template>
      <template v-else-if="updateStage === 'installed'">
        <button class="toast-btn" :disabled="networkBusy" @click="restartToUpdate">{{ i18n.update.restart }}</button>
      </template>
      <button class="toast-btn muted" @click="openUrl(info.release_url)">{{ i18n.update.changelog }}</button>
    </template>
  </ToastCard>
</template>

<style scoped>
.update-error {
  margin-top: 4px;
  color: var(--red);
  white-space: pre-wrap;
  word-break: break-word;
}
.update-hint {
  margin-top: 4px;
  color: var(--text-muted);
}
</style>
