import { computed, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { useI18n } from "./useI18n";
import { useMail } from "./useMail";
import { useRepo } from "./useRepo";
import { dismissToast, showToast } from "./useToast";

interface RepoNode {
  id: string;
  path: string;
  branch: string;
}

export function useSourceSelection(repositories: () => RepoNode[]) {
  const { openRepo, cancelPendingOpen } = useRepo();
  const { mailActive, selectMailSource } = useMail();
  const { i18n } = useI18n();
  // Выделение общее, но команды дерева Git получают только id репозитория или папки.
  const selectedRow = ref<string | { mail: string | null }>("");
  const selectedId = computed({
    get: () => typeof selectedRow.value === "string" ? selectedRow.value : "",
    set: (id: string) => { selectedRow.value = id; },
  });
  const unavailable = ref(new Set<string>());
  let errorToast: number | undefined;

  function clearError() {
    if (errorToast !== undefined) dismissToast(errorToast);
    errorToast = undefined;
  }

  function selectMail(id: string | null) {
    selectedRow.value = { mail: id };
  }

  function isMailSelected(id: string | null, active: boolean | undefined) {
    const row = selectedRow.value;
    if (row === "") return !!active;
    return typeof row !== "string" && row.mail === id;
  }

  function openMail(id: string | null) {
    cancelPendingOpen();
    clearError();
    selectedId.value = "";
    selectMailSource(id);
  }

  async function locateRepo(node: RepoNode) {
    const original = node.path;
    if (!repositories().includes(node)) return;
    clearError();
    let path: string | null;
    try {
      path = await open({ directory: true, multiple: false, title: i18n.value.repos.locate });
    } catch (e) {
      errorToast = showToast({ kind: "error", title: i18n.value.repos.pickerFailed, text: String(e) });
      return;
    }
    if (!path || node.path !== original || !repositories().includes(node)) return;
    if (repositories().some(r => r.id !== node.id && r.path === path)) {
      errorToast = showToast({ kind: "error", title: i18n.value.repos.duplicate, text: path });
      return;
    }
    await openRepoPath(path, node);
  }

  function selectRepo(node: RepoNode) {
    selectedId.value = node.id;
  }

  async function openRepoPath(path: string, node = repositories().find(r => r.path === path)) {
    clearError();
    let validated = false;
    try {
      return await openRepo(path, {
        reuseCurrent: mailActive.value,
        onValidated(info) {
          validated = true;
          if (node) {
            unavailable.value.delete(node.path);
            node.path = path;
            node.branch = info.current_branch;
          }
          selectedId.value = node?.id ?? "";
          mailActive.value = false;
        },
      });
    } catch (e) {
      // Ошибка загрузки истории после проверки пути не означает потерю репозитория.
      if (!validated && path === node?.path) {
        unavailable.value.add(path);
        if (mailActive.value && selectedId.value === node.id) selectedId.value = "";
      }
      const labels = i18n.value.repos;
      const reason = e instanceof Error ? e.message : String(e);
      errorToast = showToast({
        kind: "error",
        title: validated ? labels.loadFailed : labels.unavailable,
        text: reason.includes(path) ? reason : `${path}\n${reason}`,
        action: validated || !node ? undefined : { label: labels.locate, run: () => locateRepo(node) },
        timeout: 12000,
      });
      return false;
    }
  }

  return { selectedId, unavailable, selectRepo, openRepoPath, locateRepo, selectMail, isMailSelected, openMail };
}
