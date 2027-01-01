import { computed, ref, shallowRef, watch, type Ref } from "vue";
import { useRepo } from "@/composables/useRepo";
import { useLog } from "@/composables/useLog";
import { invoke } from "@/composables/useProgress";

export function useCommitOverlap(selection: Readonly<Ref<string[]>>) {
  const { repoPath, repoInfo } = useRepo();
  const { commits } = useLog();
  const enabled = ref(false);
  const pinned = ref<string[]>([]);
  const focus = computed(() => {
    if (!enabled.value) return [];
    return pinned.value.length ? pinned.value : selection.value;
  });
  const paths = shallowRef(new Map<string, Set<string>>());
  const pending = ref(false);
  const error = ref("");

  watch(repoPath, () => {
    enabled.value = false;
    pinned.value = [];
    paths.value = new Map();
    error.value = "";
  }, { flush: "sync" });

  watch(() => repoInfo.value?.current_branch, () => { pinned.value = []; });

  const requested = computed(() => focus.value.length
    ? [...focus.value, ...commits.value.map((commit) => commit.oid)].join(" ")
    : "");

  watch([repoPath, requested], async ([path, request], _, onCleanup) => {
    error.value = "";
    pending.value = false;
    if (!path || !request) return;
    let active = true;
    onCleanup(() => { active = false; });
    const requestedIds = new Set(request.split(" "));
    paths.value = new Map([...paths.value].filter(([oid]) => requestedIds.has(oid)));
    const missing = [...requestedIds].filter((oid) => !paths.value.has(oid));
    pending.value = missing.length > 0;
    try {
      for (let offset = 0; offset < missing.length; offset += 128) {
        const batch = missing.slice(offset, offset + 128);
        const result = await invoke<Record<string, string[]>>(
          "get_commit_paths", { repoPath: path, oids: batch }, { silent: true },
        );
        if (!active) return;
        const next = new Map(paths.value);
        for (const oid of batch) {
          if (!Array.isArray(result[oid])) throw new Error(oid);
          next.set(oid, new Set(result[oid]));
        }
        paths.value = next;
      }
    } catch (reason) {
      if (active) error.value = String(reason);
    } finally {
      if (active) pending.value = false;
    }
  });

  const overlaps = computed(() => {
    const results = new Map<string, { files: string[]; total: number; kind: "same" | "subset" | "superset" | "partial" | "none" }>();
    if (!focus.value.length) return results;
    const base = new Set<string>();
    const focused = new Set(focus.value);
    for (const oid of focused) {
      const files = paths.value.get(oid);
      if (!files) return results;
      for (const file of files) base.add(file);
    }
    for (const oid of requested.value.split(" ")) {
      const current = paths.value.get(oid);
      if (!current || focused.has(oid)) continue;
      const files = [...current].filter((path) => base.has(path));
      const kind = !files.length ? "none"
        : files.length === current.size && files.length === base.size ? "same"
        : files.length === current.size ? "subset"
        : files.length === base.size ? "superset"
        : "partial";
      results.set(oid, { files, total: current.size, kind });
    }
    return results;
  });

  return { enabled, pinned, focus, pending, error, overlaps };
}
