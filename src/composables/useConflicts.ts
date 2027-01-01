import { ref, watch } from "vue";
import { invoke } from "@/composables/useProgress";
import { useRepo } from "@/composables/useRepo";

export type RepoState =
  | "clean"
  | "merging"
  | "rebasing"
  | "cherry-picking"
  | "reverting";

const repoState = ref<RepoState>("clean");

// Защита от гонки перекрывающихся refresh: применяем только самый свежий ответ.
let refreshSeq = 0;

const { repoPath } = useRepo();
watch(repoPath, () => {
  ++refreshSeq;
  repoState.value = "clean";
}, { flush: "sync" });

export function useConflicts() {

  async function refresh() {
    const path = repoPath.value;
    if (!path) return;
    const seq = ++refreshSeq;
    const state = await invoke<RepoState>("get_repo_state", {
      repoPath: path,
    });
    if (seq !== refreshSeq || repoPath.value !== path) return;
    repoState.value = state;
  }

  async function acceptOurs(files: string[]) {
    if (!repoPath.value) return;
    await invoke("do_accept_ours", { repoPath: repoPath.value, files });
  }

  async function acceptTheirs(files: string[]) {
    if (!repoPath.value) return;
    await invoke("do_accept_theirs", { repoPath: repoPath.value, files });
  }

  async function abort() {
    if (!repoPath.value) return;
    await invoke("do_op_abort", {
      repoPath: repoPath.value,
      state: repoState.value,
    });
  }

  async function cont() {
    if (!repoPath.value) return;
    await invoke("do_op_continue", {
      repoPath: repoPath.value,
      state: repoState.value,
    });
  }

  return { repoState, refresh, acceptOurs, acceptTheirs, abort, cont };
}
