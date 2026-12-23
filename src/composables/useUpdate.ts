import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UpdateInfo, UpdateProgress } from "@/types";
import { logError, logNotice } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";

/**
 * Этапы обновления:
 * - available   — есть новая версия, автоустановка недоступна (ссылка на релиз);
 * - downloading — фоновая загрузка, ход виден в уведомлении (его можно скрыть);
 * - ready       — deb/rpm скачан и проверен, ждёт «Установить» (pkexec спросит пароль);
 * - installing  — идёт установка пакета;
 * - installed   — новая версия на месте (AppImage — сразу после загрузки), нужен перезапуск.
 */
export type UpdateStage = "available" | "downloading" | "ready" | "installing" | "installed";

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
// Релиз уже виден, но файл для автообновления ещё собирается — проверяем чаще.
const PENDING_RETRY_MS = 15 * 60 * 1000;

const updateInfo = ref<UpdateInfo | null>(null);
const updateStage = ref<UpdateStage>("available");
const updateError = ref("");
/** null — загрузка началась, но данных о ходе ещё нет. */
const updateProgress = ref<UpdateProgress | null>(null);
const updateDismissed = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;
let pendingRetry: ReturnType<typeof setTimeout> | null = null;

export function useUpdate() {
  const { i18n } = useI18n();

  async function checkForUpdate() {
    // Новая версия уже скачивается/скачана — повторно не проверяем, только
    // снова показываем уведомление, если его закрыли.
    if (updateInfo.value && updateStage.value !== "available") {
      if (updateStage.value !== "downloading") updateDismissed.value = false;
      return;
    }
    let info: UpdateInfo | null;
    try {
      info = await invoke<UpdateInfo | null>("check_for_update");
    } catch {
      return; // нет сети или ошибка API — молча, проверка фоновая
    }
    if (!info) return;
    if (info.assets_pending) {
      // Не показываем «Скачать» вручную: AppImage/deb/rpm появится в релизе
      // через несколько минут, тогда обновление скачается само.
      if (!pendingRetry) {
        pendingRetry = setTimeout(() => {
          pendingRetry = null;
          void checkForUpdate();
        }, PENDING_RETRY_MS);
      }
      return;
    }
    const isNew = info.version !== updateInfo.value?.version;
    updateInfo.value = info;
    updateError.value = "";
    if (isNew) updateDismissed.value = false;

    if (info.install_kind === "manual") {
      updateStage.value = "available";
      if (isNew) logNotice(`${i18n.value.update.available}: v${info.version}`, [info.release_url]);
      return;
    }
    // Повторная попытка после неудачи, уведомление о которой уже закрыли, —
    // не напоминаем о ней каждые 6 часов.
    const muted = !isNew && updateDismissed.value;
    updateProgress.value = null;
    updateStage.value = "downloading";
    // Без событий о ходе загрузка всё равно должна пройти.
    const unlisten = await listen<UpdateProgress>("update_progress", ({ payload }) => {
      updateProgress.value = payload;
    }).catch(() => null);
    try {
      await invoke("download_update");
      updateStage.value = info.install_kind === "appimage" ? "installed" : "ready";
      updateDismissed.value = false;
      logNotice(`${i18n.value.update.downloaded}: v${info.version}`);
    } catch (e) {
      // Не вышло скачать — откатываемся к уведомлению со ссылкой.
      updateStage.value = "available";
      updateError.value = `${i18n.value.update.downloadFailed}: ${e}`;
      if (!muted) updateDismissed.value = false;
      logError(updateError.value);
    } finally {
      unlisten?.();
    }
  }

  async function installUpdate() {
    if (updateStage.value !== "ready") return;
    updateStage.value = "installing";
    updateError.value = "";
    try {
      await invoke("install_update");
      updateStage.value = "installed";
      logNotice(`${i18n.value.update.installed}: v${updateInfo.value?.version}`);
    } catch (e) {
      updateStage.value = "ready";
      const message = String(e);
      updateError.value = message === "cancelled" ? i18n.value.update.cancelled : message;
      if (message !== "cancelled") logError(`${i18n.value.update.installFailed}: ${message}`);
    }
  }

  async function restartToUpdate() {
    try {
      await invoke("restart_to_update");
    } catch (e) {
      updateError.value = String(e);
      logError(`${i18n.value.update.restartFailed}: ${e}`);
    }
  }

  /** Проверка при старте и затем периодически. */
  function startUpdateChecks() {
    checkForUpdate();
    if (!timer) timer = setInterval(checkForUpdate, CHECK_INTERVAL_MS);
  }

  return {
    updateInfo,
    updateStage,
    updateError,
    updateProgress,
    updateDismissed,
    checkForUpdate,
    startUpdateChecks,
    installUpdate,
    restartToUpdate,
  };
}
