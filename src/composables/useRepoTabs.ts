import { computed, reactive, shallowRef } from "vue";
import { useRepo } from "./useRepo";

const STORAGE_KEY = "gitstream:repository-tabs";

export interface RepositoryTab {
  path: string;
  name: string;
  worktreeParent: string | null;
}

export interface RepositoryView {
  commit: string | null;
  file: string | null;
  side: "staged" | "unstaged" | "commit" | null;
  scrollTop: number;
  minimumRows: number;
  query: string;
  searchScrollTop: number;
}

const nullableString = (value: unknown) => typeof value === "string" && value ? value : null;
const nonnegative = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

function readWorkspace() {
  const tabs: RepositoryTab[] = [];
  const views = new Map<string, RepositoryView>();
  const drafts = new Map<string, string>();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    const opened = new Set<string>();
    for (const tab of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (!tab || typeof tab.path !== "string" || !tab.path || opened.has(tab.path)) continue;
      opened.add(tab.path);
      tabs.push({
        path: tab.path,
        name: nullableString(tab.name) ?? repositoryName(tab.path),
        worktreeParent: nullableString(tab.worktreeParent),
      });
    }
    for (const [path, value] of Object.entries(saved?.views ?? {})) {
      if (!value || typeof value !== "object") continue;
      const view = value as Record<string, unknown>;
      views.set(path, {
        commit: nullableString(view.commit),
        file: nullableString(view.file),
        side: view.side === "staged" || view.side === "unstaged" || view.side === "commit" ? view.side : null,
        scrollTop: nonnegative(view.scrollTop),
        minimumRows: nonnegative(view.minimumRows),
        query: nullableString(view.query) ?? "",
        searchScrollTop: nonnegative(view.searchScrollTop),
      });
    }
    for (const [path, message] of Object.entries(saved?.drafts ?? {})) {
      if (typeof message === "string" && message) drafts.set(path, message);
    }
  } catch {
    // Продолжаем с сессией в памяти, если хранилище недоступно.
  }
  return { tabs, views, drafts };
}

function repositoryName(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

const saved = readWorkspace();
const tabs = shallowRef(saved.tabs);
const views = saved.views;
const drafts = reactive(saved.drafts);

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      tabs: tabs.value,
      views: Object.fromEntries(views),
      drafts: Object.fromEntries(drafts),
    }));
  } catch {
    // Вкладки и черновики остаются доступны до выхода из приложения.
  }
}

function openTab(path: string, worktreeParent: string | null, label?: string) {
  const tab = tabs.value.find(t => t.path === path);
  const name = label || tab?.name || repositoryName(path);
  if (!tab) tabs.value = [...tabs.value, { path, name, worktreeParent }];
  else if (tab.name !== name || tab.worktreeParent !== worktreeParent) {
    tabs.value = tabs.value.map(item => item === tab ? { path, name, worktreeParent } : item);
  } else return;
  persist();
}

function closeTab(path: string) {
  const index = tabs.value.findIndex(tab => tab.path === path);
  if (index < 0) return null;
  tabs.value = tabs.value.filter(tab => tab.path !== path);
  persist();
  return tabs.value[index] ?? tabs.value[index - 1] ?? null;
}

function renameTab(path: string, name: string) {
  const tab = tabs.value.find(item => item.path === path);
  if (tab) openTab(path, tab.worktreeParent, name);
}

function saveView(path: string, view: RepositoryView) {
  views.set(path, view);
  persist();
}

export function useRepoTabs() {
  return {
    tabs,
    openTab,
    closeTab,
    renameTab,
    saveView,
    readView: (path: string) => views.get(path),
  };
}

export function useCommitDraft() {
  const { repoPath } = useRepo();
  const message = computed({
    get: () => repoPath.value ? drafts.get(repoPath.value) ?? "" : "",
    set(value: string) {
      const path = repoPath.value;
      if (!path) return;
      if (value) drafts.set(path, value);
      else drafts.delete(path);
      persist();
    },
  });
  function clearDraft(path: string, submitted: string) {
    if (drafts.get(path) !== submitted) return;
    drafts.delete(path);
    persist();
  }
  return { message, clearDraft };
}
