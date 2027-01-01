import { computed, reactive } from "vue";
import { useRepo } from "./useRepo";

const activeRepositories = reactive(new Set<string>());
const anyIndexBusy = computed(() => activeRepositories.size > 0);

export function useIndexActivity() {
  const { repoPath } = useRepo();
  const indexBusy = computed(() => !!repoPath.value && activeRepositories.has(repoPath.value));

  async function runIndexOperation<T>(path: string, operation: () => Promise<T>): Promise<T> {
    if (activeRepositories.has(path)) throw new Error("A Git index operation is already in progress");
    activeRepositories.add(path);
    try {
      return await operation();
    } finally {
      activeRepositories.delete(path);
    }
  }

  return { indexBusy, anyIndexBusy, runIndexOperation };
}
