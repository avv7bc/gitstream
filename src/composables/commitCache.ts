import { invoke } from "@/composables/useProgress";
import type { CommitFile, FileDiff } from "@/types";

export function commitCache(maxEntries: number, maxBytes: number) {
  const entries = new Map<string, { value: Promise<unknown>; size: number }>();
  let total = 0;
  return function read<T>(repo: string, oid: string, variant: string, load: () => Promise<T>): Promise<T> {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(oid)) return load();
    const key = JSON.stringify([repo, oid, variant]);
    const hit = entries.get(key);
    if (hit) {
      entries.delete(key);
      entries.set(key, hit);
      return hit.value as Promise<T>;
    }
    const entry = { value: load(), size: 0 };
    entries.set(key, entry);
    entry.value.then(data => {
      if (entries.get(key) !== entry) return;
      // Ограничиваем и число объектов, и размер сериализованных патчей.
      entry.size = 2 * JSON.stringify(data).length;
      if (entry.size > maxBytes) {
        entries.delete(key);
        return;
      }
      total += entry.size;
      while (entries.size > maxEntries || total > maxBytes) {
        const [first, oldest] = entries.entries().next().value!;
        entries.delete(first);
        total -= oldest.size;
      }
    }, () => entries.delete(key));
    return entry.value;
  };
}

const read = commitCache(96, 16 * 1024 * 1024);

export function commitFiles(repoPath: string, oid: string) {
  return read(repoPath, oid, "changes", () => invoke<CommitFile[]>("get_diff_commit", { repoPath, oid }));
}

export function commitTree(repoPath: string, oid: string) {
  return read(repoPath, oid, "tree", () => invoke<string[]>("list_files_at", { repoPath, oid }));
}

export function commitFile(repoPath: string, oid: string, file: string, context?: number) {
  return read(repoPath, oid, JSON.stringify([file, context]), () =>
    invoke<FileDiff>("get_diff_commit_file", { repoPath, oid, file, context }));
}
