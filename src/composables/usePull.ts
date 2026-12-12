import { computed, reactive } from "vue";
import { invoke, logError, logNotice } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useRepo } from "@/composables/useRepo";

export type PullMode = "merge" | "rebase" | "ff-only";

export interface PullTarget {
  branch: string;
  head: string;
  remote: string;
  reference: string;
}

export interface PullStashOptions {
  includeUntracked: boolean;
}

export interface PullRequest {
  target: PullTarget;
  mode: PullMode;
  stash?: PullStashOptions;
}

interface Preferences {
  mode: PullMode;
  saveChanges: boolean;
  includeUntracked: boolean;
}

export function readPullPreferences(repo: string): Preferences {
  const defaults: Preferences = { mode: "merge", saveChanges: false, includeUntracked: true };
  try {
    const saved = JSON.parse(localStorage.getItem(`gitstream:pull:${repo}`) ?? "null");
    if (!saved) return defaults;
    return {
      mode: ["merge", "rebase", "ff-only"].includes(saved.mode) ? saved.mode : defaults.mode,
      saveChanges: saved.saveChanges === true,
      includeUntracked: saved.includeUntracked !== false,
    };
  } catch {
    return defaults;
  }
}

export function savePullPreferences(repo: string, preferences: Preferences) {
  localStorage.setItem(`gitstream:pull:${repo}`, JSON.stringify(preferences));
}

export interface PullOutcome {
  status: "complete" | "restored" | "blocked" | "stash_pending" | "restore_failed" | "retry_failed" | "backup_kept";
  details: string;
  stash_oid: string | null;
}

type PullNotice = PullOutcome & { branch: string };
const notices = reactive(new Map<string, PullNotice>());
const restoring = reactive(new Set<string>());

export function showPullOutcome(repo: string, branch: string, outcome: PullOutcome) {
  notices.set(repo, { ...outcome, branch });
  const t = useI18n().i18n.value.pullNotice;
  const failed = ["blocked", "restore_failed", "retry_failed"].includes(outcome.status);
  const showDetails = failed || outcome.status === "stash_pending";
  logNotice(t[outcome.status], [
    outcome.stash_oid ? `${t.backup} ${outcome.stash_oid.slice(0, 12)}` : null,
    showDetails ? outcome.details : null,
  ], failed);
}

export function usePullNotice() {
  const { repoPath } = useRepo();
  const notice = computed(() => repoPath.value ? notices.get(repoPath.value) ?? null : null);
  const isRestoring = computed(() => !!repoPath.value && restoring.has(repoPath.value));

  function dismiss() {
    if (repoPath.value) notices.delete(repoPath.value);
  }

  async function restore() {
    const path = repoPath.value;
    const pending = notice.value;
    if (!path || !pending?.stash_oid || restoring.has(path)) return;
    restoring.add(path);
    try {
      const outcome = await invoke<PullOutcome>("do_restore_pull_stash", {
        repoPath: path,
        branch: pending.branch,
        oid: pending.stash_oid,
      });
      showPullOutcome(path, pending.branch, outcome);
    } catch (error) {
      logError(String(error));
    } finally {
      restoring.delete(path);
    }
  }

  return { notice, isRestoring, dismiss, restore };
}
