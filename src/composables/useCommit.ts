import { invoke } from "@/composables/useProgress";
import { useIndexActivity } from "./useIndexActivity";
import { useRepo } from "@/composables/useRepo";

export function useCommit() {
  const { repoPath } = useRepo();
  const { runIndexOperation } = useIndexActivity();

  async function commit(message: string, amend: boolean) {
    const path = repoPath.value;
    if (!path) return;
    await runIndexOperation(path, () => invoke("do_commit", { repoPath: path, message, amend }));
  }

  return { commit };
}
