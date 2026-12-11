import { computed, ref } from "vue";
import { invoke, logError } from "@/composables/useProgress";
import { useRepo } from "@/composables/useRepo";
import { useSettings } from "@/composables/useSettings";
import { useSync } from "@/composables/useSync";
import { showPullOutcome, type PullOutcome, type PullRequest } from "@/composables/usePull";

const foregroundOperations = ref(0);
const isBusy = computed(() => foregroundOperations.value > 0);
const backgroundJobs = new Map<string, Promise<string>>();

// Push отклонён, потому что на remote есть коммиты, которых нет локально.
export function isRejectedNeedsFetch(e: unknown): boolean {
  return /fetch first|non-fast-forward/i.test(String(e));
}

export function useRemote() {
  const { repoPath } = useRepo();
  const { networkTimeoutSecs } = useSettings();
  const { diagnose, dismiss, situation } = useSync();

  // Ошибки сетевых операций уходят в Git output (красным, с авто-открытием
  // панели) — без модальных окон. Возвращает true при успехе.
  async function wrapAsync(path: string, fn: () => Promise<unknown>): Promise<boolean> {
    foregroundOperations.value++;
    try {
      await backgroundJobs.get(path)?.catch(() => undefined);
      if (repoPath.value !== path) return false;
      await fn();
      return true;
    } catch (e) {
      logError(String(e));
      return false;
    } finally {
      foregroundOperations.value--;
    }
  }

  function fetchInBackground(path: string, remote: string) {
    if (isBusy.value || backgroundJobs.has(path)) return;
    const job = invoke<string>("do_fetch", {
      repoPath: path,
      remote,
      background: true,
      timeoutSecs: networkTimeoutSecs.value,
    });
    backgroundJobs.set(path, job);
    const clearJob = () => backgroundJobs.delete(path);
    void job.then(clearJob, clearJob);
    return job;
  }

  async function fetchRemote(remote: string, prune = false) {
    const path = repoPath.value;
    if (!path) return false;
    return wrapAsync(path, () =>
      invoke("do_fetch", {
        repoPath: path,
        remote,
        prune,
        timeoutSecs: networkTimeoutSecs.value,
      })
    );
  }

  // Полная синхронизация тегов с remote: --force обновляет разошедшиеся теги,
  // --prune-tags удаляет локальные теги, которых уже нет на remote. Операция
  // деструктивна для локальных тегов, поэтому вызывается только по явному
  // действию пользователя. Возвращает true при успехе.
  async function syncTags(remote: string): Promise<boolean> {
    const path = repoPath.value;
    if (!path) return false;
    return wrapAsync(path, () =>
      invoke("do_fetch", {
        repoPath: path,
        remote,
        prune: false,
        forceTags: true,
        pruneTags: true,
        timeoutSecs: networkTimeoutSecs.value,
      })
    );
  }

  async function fetchAll(prune = false) {
    const path = repoPath.value;
    if (!path) return false;
    return wrapAsync(path, () =>
      invoke("do_fetch_all", {
        repoPath: path,
        prune,
        timeoutSecs: networkTimeoutSecs.value,
      })
    );
  }

  async function pull(request: PullRequest) {
    const path = repoPath.value;
    if (!path) return false;
    return wrapAsync(path, async () => {
      const outcome = await invoke<PullOutcome>("do_pull", {
        repoPath: path,
        ...request,
        timeoutSecs: networkTimeoutSecs.value,
      });
      showPullOutcome(path, request.target.branch, outcome);
      if (repoPath.value === path
        && situation.value?.target_ref === request.target.reference
        && situation.value.branch === request.target.branch
        && ["complete", "restored", "restore_failed", "backup_kept"].includes(outcome.status)) {
        dismiss();
      }
    });
  }

  async function push(remote: string, force: boolean) {
    const path = repoPath.value;
    if (!path) return;
    foregroundOperations.value++;
    try {
      await backgroundJobs.get(path)?.catch(() => undefined);
      if (repoPath.value !== path) return;
      await invoke("do_push", {
        repoPath: path,
        remote,
        force,
        timeoutSecs: networkTimeoutSecs.value,
      });
      // Успешный push устраняет расхождение — гасим прежнюю ситуацию.
      if (repoPath.value === path) dismiss();
    } catch (e) {
      logError(String(e));
      // Автоматический fetch: подтягиваем удалённые коммиты, чтобы причина
      // отказа была видна в графе и behind-счётчике, а remote-tracking ref
      // стал актуальным для диагностики.
      if (isRejectedNeedsFetch(e)) {
        try {
          await invoke("do_fetch", {
            repoPath: path,
            remote,
            prune: false,
            timeoutSecs: networkTimeoutSecs.value,
          });
        } catch (fe) {
          logError(String(fe));
        }
        // Распознаём ситуацию и показываем Sync Assistant с решениями
        // вместо немой красной строки в Git output.
        if (repoPath.value === path) await diagnose(remote);
      }
    } finally {
      foregroundOperations.value--;
    }
  }

  return { isBusy, fetchInBackground, fetchRemote, fetchAll, syncTags, pull, push };
}
