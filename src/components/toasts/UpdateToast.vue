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
const { updateStage, updateError, updateProgress, installUpdate, restartToUpdate } = useUpdate();

// Не перезапускаем посреди push/pull/fetch — операция оборвётся.
const networkBusy = computed(() => repoNetworkOps.value.size > 0);

const percent = computed(() => {
  const p = updateProgress.value;
  return p?.total ? Math.min(100, Math.floor((p.done / p.total) * 100)) : null;
});

const progressText = computed(() => {
  const u = i18n.value.update;
  const p = updateProgress.value;
  if (!p?.total) return u.downloadStarting;
  const mb = (bytes: number) => String(Math.round(bytes / 1024 / 1024));
  return u.downloadProgress.replace("{done}", mb(p.done)).replace("{total}", mb(p.total));
});

const title = computed(() => {
  switch (updateStage.value) {
    case "downloading":
      return i18n.value.update.downloading;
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
    :close-label="updateStage === 'downloading' ? i18n.update.hide : i18n.update.dismiss"
    @close="emit('dismiss')"
  >
    <!-- aria-live="off": иначе скринридер зачитывал бы каждое изменение процента. -->
    <div v-if="updateStage === 'downloading'" class="update-download" aria-live="off">
      <div class="update-download-text">
        <span>v{{ info.version }} — {{ progressText }}</span>
        <span v-if="percent !== null">{{ percent }}%</span>
      </div>
      <div
        class="update-bar"
        role="progressbar"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="percent ?? undefined"
        :aria-label="i18n.update.downloading"
      >
        <div class="update-bar-fill" :style="{ width: `${percent ?? 0}%` }" />
      </div>
    </div>
    <p v-else>v{{ info.version }}<template v-if="text"> — {{ text }}</template></p>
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
.update-download {
  display: grid;
  gap: 6px;
  white-space: normal;
}
.update-download-text {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}
.update-bar {
  height: 4px;
  border-radius: 2px;
  overflow: hidden;
  background: var(--border);
}
.update-bar-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.2s linear;
}
@media (prefers-reduced-motion: reduce) {
  .update-bar-fill { transition: none; }
}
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
