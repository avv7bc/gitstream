import { computed, ref, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UpdateInfo, UpdateProgress } from "@/types";
import { logError, logNotice } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { showToast, trackToast } from "@/composables/useToast";

export type UpdateStage =
  | "idle" | "checking" | "current" | "pending" | "checkFailed"
  | "available" | "downloading" | "ready" | "installing" | "installed" | "restarting";

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PENDING_RETRY_MS = 15 * 60 * 1000;
const LATER_KEY = "gitstream-update-later";

function preference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function save(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Session only. */ }
}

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

  async function openRelease() {
    if (!updateInfo.value) return;
    try {
      await invoke("open_url", { url: updateInfo.value.release_url });
    } catch (e) {
      showToast({ kind: "error", title: i18n.value.update.changelog, text: String(e) });
    }
  }

  async function checkForUpdate(manual = false) {
    if (!canCheck.value) return;
    clearTimeout(pendingRetry);
    const previous = updateInfo.value;
    updateStage.value = "checking";
    updateError.value = "";
    let info: UpdateInfo | null;
    try {
      info = await invoke<UpdateInfo | null>("check_for_update");
    } catch (e) {
      updateStage.value = previous && !previous.assets_pending ? "available" : "checkFailed";
      if (manual) showToast({ kind: "error", title: i18n.value.update.checkFailed, text: String(e) });
      return;
    }
    updateInfo.value = info;
    if (!info) {
      updateStage.value = "current";
      if (manual) showToast({ kind: "success", title: i18n.value.update.current });
      return;
    }
    if (info.assets_pending) {
      updateStage.value = "pending";
      if (manual) showToast({ title: i18n.value.update.pending });
      pendingRetry = setTimeout(() => void checkForUpdate(), PENDING_RETRY_MS);
      return;
    }
    updateStage.value = "available";
    if (previous?.version !== info.version || previous.assets_pending) {
      logNotice(`${i18n.value.update.available} · v${info.version}`, [info.release_url]);
    }
    if (manual) revealUpdate();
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
      revealUpdate();
      logNotice(i18n.value.update.downloadFailed, [String(e)], true);
    } finally {
      unlisten?.();
    }
  }

  async function installAndRestart(busy: () => boolean, prepare: () => Promise<boolean>) {
    if (busy() || !["ready", "installed"].includes(updateStage.value)) return;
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
        revealUpdate();
        if (message !== "cancelled") logNotice(i18n.value.update.installFailed, [updateError.value], true);
        return;
      }
    }
    // Пока открыт запрос пароля, может начаться новая операция Git.
    if (busy()) return;
    updateStage.value = "restarting";
    try {
      if (!await prepare()) {
        updateStage.value = "installed";
        updateError.value = i18n.value.update.draft;
        revealUpdate();
        return;
      }
      if (busy()) {
        updateStage.value = "installed";
        return;
      }
      await invoke("restart_to_update");
    } catch (e) {
      updateStage.value = "installed";
      updateError.value = String(e);
      revealUpdate();
      logError(`${i18n.value.update.restartFailed} · ${e}`);
    }
  }

  function startUpdateChecks(busy: () => boolean, prepare: () => Promise<boolean>) {
    const bytesPerSecond = ref<number | null>(null);
    const transfer = computed(() => updateStage.value === "downloading" ? updateProgress.value : null);
    const stopSpeed = watch(() => !!transfer.value, (active, _, onCleanup) => {
      bytesPerSecond.value = null;
      if (!active) return;
      // Замеры по таймеру сглаживают рывки сети и обнуляют скорость при паузе без событий.
      const sample = () => ({ time: performance.now(), done: transfer.value!.done });
      const samples = [sample()];
      const interval = setInterval(() => {
        const now = sample();
        const first = samples[0];
        const elapsed = now.time - first.time;
        if (elapsed > 0) bytesPerSecond.value = Math.max(0, now.done - first.done) * 1000 / elapsed;
        samples.push(now);
        if (samples.length > 4) samples.shift();
      }, 500);
      onCleanup(() => clearInterval(interval));
    }, { flush: "sync" });

    function apply() {
      if (updateInfo.value?.install_kind === "manual") return openRelease();
      if (updateStage.value === "available") return downloadUpdate();
      updateError.value = "";
    }

    // После ошибки ждём явного повтора, даже если операция Git уже закончилась.
    const stopApply = watch([busy, updateStage, updateError], ([blocked, stage, error]) => {
      if (!blocked && !error && (stage === "ready" || stage === "installed")) {
        void installAndRestart(busy, prepare);
      }
    });
    const stopToast = trackToast(() => {
      const info = updateInfo.value;
      if (!info || !showUpdate.value) return null;
      const t = i18n.value.update;
      const stage = updateStage.value;
      const error = updateError.value;
      const manual = info.install_kind === "manual";
      const canApply = stage === "available" || !!error;
      let title = canApply ? t.available : t.inProgress;
      if (error) {
        if (stage === "installed") title = t.restartFailed;
        else if (stage === "ready") title = t.installFailed;
        else title = t.downloadFailed;
      }
      let progressLabel = t.waitOperation;
      if (stage === "downloading") progressLabel = t.progress;
      if (stage === "checking" || stage === "installing" || stage === "restarting") progressLabel = t[stage];
      return {
        title: `${title} · v${info.version}`,
        text: error || (manual ? t.manualHint : t.restartHint),
        kind: error ? "error" : "info",
        icon: error ? undefined : "download",
        onClose: dismissUpdate,
        action: canApply ? { label: error ? t.retry : t.update, run: apply, keepOpen: true } : undefined,
        progress: canApply ? undefined : {
          label: progressLabel,
          percent: transfer.value ? percent.value : null,
          transfer: transfer.value ? { ...transfer.value, bytesPerSecond: bytesPerSecond.value } : undefined,
        },
      };
    });
    void checkForUpdate();
    timer ??= setInterval(() => void checkForUpdate(), CHECK_INTERVAL_MS);
    return () => {
      stopToast();
      stopApply();
      stopSpeed();
      clearInterval(timer);
      clearTimeout(pendingRetry);
      timer = undefined;
    };
  }

  return {
    updateInfo, updateStage, updateError, updateProgress, percent, showUpdate,
    canCheck, checkForUpdate, startUpdateChecks, openRelease,
    dismissUpdate, revealUpdate, downloadUpdate, installAndRestart,
  };
}
