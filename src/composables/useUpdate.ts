import { computed, ref, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UpdateInfo, UpdateProgress } from "@/types";
import { logError, logNotice } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";

export type UpdateStage =
  | "idle" | "checking" | "current" | "pending" | "checkFailed"
  | "available" | "downloading" | "ready" | "installing" | "installed" | "restarting";

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PENDING_RETRY_MS = 15 * 60 * 1000;
const AUTO_KEY = "gitstream-auto-download";
const LATER_KEY = "gitstream-update-later";

function preference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function save(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Session only. */ }
}

const autoDownload = ref(preference(AUTO_KEY) !== "false");
const dismissedVersion = ref(preference(LATER_KEY));
const updateInfo = shallowRef<UpdateInfo | null>(null);
const updateStage = ref<UpdateStage>("idle");
const updateError = ref("");
const updateProgress = shallowRef<UpdateProgress | null>(null);
const canCheck = computed(() => ["idle", "current", "pending", "checkFailed", "available"].includes(updateStage.value));
const showUpdate = computed(() => !!updateInfo.value && !updateInfo.value.assets_pending
  && updateInfo.value.version !== dismissedVersion.value);
const percent = computed(() => {
  const p = updateProgress.value;
  if (!p?.total) return null;
  return p.done >= p.total ? 100 : Math.min(99, Math.round(p.done * 100 / p.total));
});

let timer: ReturnType<typeof setInterval> | undefined;
let pendingRetry: ReturnType<typeof setTimeout> | undefined;

export function useUpdate() {
  const { i18n } = useI18n();

  function dismissUpdate() {
    dismissedVersion.value = updateInfo.value?.version ?? "";
    save(LATER_KEY, dismissedVersion.value);
  }

  function revealUpdate() {
    dismissedVersion.value = "";
    save(LATER_KEY, "");
  }

  function setAutoDownload(enabled: boolean) {
    autoDownload.value = enabled;
    save(AUTO_KEY, String(enabled));
    if (enabled && updateStage.value === "available") void downloadUpdate();
  }

  async function checkForUpdate(manual = false) {
    if (!canCheck.value) return;
    if (manual) revealUpdate();
    clearTimeout(pendingRetry);
    const previous = updateInfo.value;
    updateStage.value = "checking";
    updateError.value = "";
    let info: UpdateInfo | null;
    try {
      info = await invoke<UpdateInfo | null>("check_for_update");
    } catch (e) {
      updateStage.value = "checkFailed";
      updateError.value = String(e);
      if (manual) logNotice(i18n.value.update.checkFailed, [String(e)], true);
      return;
    }
    updateInfo.value = info;
    if (!info) {
      updateStage.value = "current";
      return;
    }
    if (info.assets_pending) {
      updateStage.value = "pending";
      pendingRetry = setTimeout(() => void checkForUpdate(), PENDING_RETRY_MS);
      return;
    }
    updateStage.value = "available";
    if (previous?.version !== info.version || previous.assets_pending) {
      logNotice(`${i18n.value.update.available} · v${info.version}`, [info.release_url]);
    }
    if (autoDownload.value && showUpdate.value) await downloadUpdate();
  }

  async function downloadUpdate() {
    const info = updateInfo.value;
    if (!info || info.install_kind === "manual" || updateStage.value !== "available") return;
    revealUpdate();
    updateProgress.value = null;
    updateError.value = "";
    updateStage.value = "downloading";
    const unlisten = await listen<UpdateProgress>("update_progress", ({ payload }) => {
      updateProgress.value = payload;
    }).catch(() => null);
    try {
      await invoke("download_update");
      updateStage.value = "ready";
      logNotice(`${i18n.value.update.downloaded} · v${info.version}`);
    } catch (e) {
      updateStage.value = "available";
      updateError.value = String(e);
      logNotice(i18n.value.update.downloadFailed, [String(e)], true);
    } finally {
      unlisten?.();
    }
  }

  async function installAndRestart(busy: () => boolean, prepare: () => Promise<boolean>) {
    if (busy() || !["ready", "installed"].includes(updateStage.value)) return;
    revealUpdate();
    updateError.value = "";
    if (updateStage.value === "ready") {
      updateStage.value = "installing";
      try {
        await invoke("install_update");
        updateStage.value = "installed";
        logNotice(`${i18n.value.update.installed} · v${updateInfo.value?.version}`);
      } catch (e) {
        const message = String(e);
        updateStage.value = message === "invalid_download" ? "available" : "ready";
        updateError.value = message === "cancelled" ? i18n.value.update.cancelled
          : message === "invalid_download" ? i18n.value.update.invalidDownload : message;
        if (message !== "cancelled") logNotice(i18n.value.update.installFailed, [updateError.value], true);
        return;
      }
    }
    // Пока открыт запрос пароля, может начаться новая операция Git.
    if (busy()) return;
    updateStage.value = "restarting";
    try {
      if (!await prepare() || busy()) {
        updateStage.value = "installed";
        return;
      }
      await invoke("restart_to_update");
    } catch (e) {
      updateStage.value = "installed";
      updateError.value = String(e);
      logError(`${i18n.value.update.restartFailed} · ${e}`);
    }
  }

  function startUpdateChecks() {
    void checkForUpdate();
    timer ??= setInterval(() => void checkForUpdate(), CHECK_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(pendingRetry);
      timer = undefined;
    };
  }

  return {
    updateInfo, updateStage, updateError, updateProgress, percent, showUpdate,
    autoDownload, setAutoDownload, canCheck, checkForUpdate, startUpdateChecks,
    dismissUpdate, revealUpdate, downloadUpdate, installAndRestart,
  };
}
