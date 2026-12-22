<script setup lang="ts">
import { ref, computed, watch, onMounted } from "vue";
import { invoke, repoNetworkOps } from "@/composables/useProgress";
import { useRepo } from "@/composables/useRepo";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import type { RepoInfo } from "@/types";
import { useSettings } from "@/composables/useSettings";
import { logError } from "@/composables/useProgress";
import AddGroupDialog from "@/components/dialogs/AddGroupDialog.vue";
import AddRepositoryDialog from "@/components/dialogs/AddRepositoryDialog.vue";
import CloneRepositoryDialog from "@/components/dialogs/CloneRepositoryDialog.vue";
import RenameNodeDialog from "@/components/dialogs/RenameNodeDialog.vue";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import MailIcon from "@/components/mail/MailIcon.vue";
import MailWizard from "@/components/mail/MailWizard.vue";
import { explain, useMail } from "@/composables/useMail";

const { i18n } = useI18n();
const { networkTimeoutSecs } = useSettings();

defineProps<{
  backgroundFetchErrors: Set<string>;
  incomingCommits: number;
}>();

const emit = defineEmits<{
  // Добавлен новый существующий репозиторий — App откроет его и сделает pull.
  "repo-added": [path: string];
}>();

// --- Tree node types ---
interface RepoNode {
  id: string;
  type: "repo";
  name: string;
  path: string;
  branch: string;
  hasChanges: boolean;
}

interface FolderNode {
  id: string;
  type: "folder";
  name: string;
  children: TreeNode[];
  expanded: boolean;
}

/** Почтовая учётка. Сами данные — в useMail, здесь только место в дереве. */
interface MailNode {
  id: string;
  type: "mail";
  name: string;
  account: string;
}

type TreeNode = RepoNode | FolderNode | MailNode;

// --- Persistence ---
const TREE_KEY = "gitstream:repo-tree";
const TREE_NEXT_ID_KEY = "gitstream:repo-tree-next-id";

function loadTree(): TreeNode[] {
  try {
    const raw = localStorage.getItem(TREE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveTree() {
  localStorage.setItem(TREE_KEY, JSON.stringify(tree.value));
  localStorage.setItem(TREE_NEXT_ID_KEY, String(nextId));
}

// --- State ---
const { repoPath, repoInfo, openRepo, closeRepo } = useRepo();

let nextId = Number(localStorage.getItem(TREE_NEXT_ID_KEY)) || 100;
const tree = ref<TreeNode[]>(loadTree());

const selectedId = ref("");

const mail = useMail();
const { accounts: mailAccounts, mailActive, accountFilter, syncing, syncErrors, unreadBy, wizardOpen, wizardName, laneColor } = mail;

// --- Drag & Drop state ---
const draggedId = ref<string | null>(null);
const dropTargetId = ref<string | null>(null);
const dropPosition = ref<"inside" | "before" | "after" | null>(null);

// --- Helpers ---
function findNode(nodes: TreeNode[], id: string): TreeNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.type === "folder") {
      const found = findNode(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

function removeNode(nodes: TreeNode[], id: string): TreeNode | null {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].id === id) {
      return nodes.splice(i, 1)[0];
    }
    const n = nodes[i];
    if (n.type === "folder") {
      const found = removeNode(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

function isDescendant(parentId: string, childId: string, nodes: TreeNode[]): boolean {
  const parent = findNode(nodes, parentId);
  if (!parent || parent.type !== "folder") return false;
  if (parent.children.some((c) => c.id === childId)) return true;
  return parent.children.some(
    (c) => c.type === "folder" && isDescendant(c.id, childId, nodes)
  );
}

function insertAt(nodes: TreeNode[], targetId: string, node: TreeNode, pos: "before" | "after") {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].id === targetId) {
      nodes.splice(pos === "before" ? i : i + 1, 0, node);
      return true;
    }
    const n = nodes[i];
    if (n.type === "folder") {
      if (insertAt(n.children, targetId, node, pos)) return true;
    }
  }
  return false;
}

// Папки всегда отображаются по алфавиту. Сортируем рекурсивно и in-place, не
// трогая позиции репозиториев: переставляем только узлы-папки в занятых ими
// слотах. Ссылки на объекты узлов сохраняются — expanded/выбор/реактивность
// не ломаются.
function sortFolders(nodes: TreeNode[]) {
  for (const n of nodes) {
    if (n.type === "folder") sortFolders(n.children);
  }
  const slots: number[] = [];
  const folders: FolderNode[] = [];
  nodes.forEach((n, i) => {
    if (n.type === "folder") {
      slots.push(i);
      folders.push(n);
    }
  });
  folders.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
  slots.forEach((idx, k) => {
    nodes[idx] = folders[k];
  });
}

function applyFolderSort() {
  sortFolders(tree.value);
  saveTree();
}

// --- Плоский список видимых строк ---
// Дерево рендерится одним списком строк с глубиной: так вложенные папки
// любой глубины показывают своё содержимое (шаблон не ограничен двумя
// уровнями). Строки глубины 0 и 1 выглядят как раньше (класс .indented),
// для более глубоких добавляется отступ-распорка .tree-indent.
const INDENT_STEP = 14;

interface TreeRow {
  node: TreeNode;
  depth: number;
}

const visibleRows = computed<TreeRow[]>(() => {
  const out: TreeRow[] = [];
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const node of nodes) {
      out.push({ node, depth });
      if (node.type === "folder" && node.expanded) walk(node.children, depth + 1);
    }
  };
  walk(tree.value, 0);
  return out;
});

// Число репозиториев в папке (рекурсивно) — для счётчика .folder-count.
function folderRepoCount(node: FolderNode): number {
  return findAllRepos(node.children).length;
}

// Число изменённых файлов рабочей копии открытого репозитория (.changes-count).
const { files } = useFiles();
const changesCount = computed(() => files.value.filter((f) => f.staged !== "unchanged").length);

// --- Toggle folder ---
function toggleFolder(node: FolderNode) {
  node.expanded = !node.expanded;
}

// --- Select ---
function selectNode(node: TreeNode) {
  selectedId.value = node.id;
  if (node.type === "mail") mail.openAccount(node.account);
  // Из почты к уже открытому репозиторию возвращает одиночный клик.
  else if (mailActive.value && node.type === "repo" && node.path === repoPath.value) mailActive.value = false;
}

function findMailNode(nodes: TreeNode[], account: string): MailNode | null {
  for (const n of nodes) {
    if (n.type === "mail" && n.account === account) return n;
    const found = n.type === "folder" ? findMailNode(n.children, account) : null;
    if (found) return found;
  }
  return null;
}
// Учётки живут в настройках приложения, а их место — в дереве: сверяем одно с другим.
watch(mailAccounts, (list) => {
  if (!mail.loadError.value) {
    const drop = (nodes: TreeNode[]) => {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        if (n.type === "mail" && !list.some((a) => a.id === n.account)) nodes.splice(i, 1);
        else if (n.type === "folder") drop(n.children);
      }
    };
    drop(tree.value);
  }
  for (const a of list) {
    const n = findMailNode(tree.value, a.id);
    if (!n) tree.value.push({ id: `m${nextId++}`, type: "mail", name: a.name, account: a.id });
    else if (n.name !== a.name) n.name = a.name;
  }
});
const isActiveMail = (node: TreeNode) => mailActive.value && node.type === "mail" && !!accountFilter.value?.has(node.account);
const mailProblem = (id: string) => { const e = syncErrors.value.get(id); return e ? explain(e) : ""; };
const folderOptions = computed(() => {
  const out: { id: string; name: string }[] = [];
  const walk = (nodes: TreeNode[], prefix: string) => {
    for (const n of nodes) if (n.type === "folder") { out.push({ id: n.id, name: prefix + n.name }); walk(n.children, `${prefix}${n.name} / `); }
  };
  walk(tree.value, "");
  return out;
});
function openMailWizard() {
  closeCtxMenu();
  wizardOpen.value = true;
}
function onMailAdded(account: string, folderId: string) {
  wizardOpen.value = false;
  const node = findMailNode(tree.value, account);
  const folder = folderId ? findNode(tree.value, folderId) : null;
  if (node && folder?.type === "folder") {
    removeNode(tree.value, node.id);
    folder.children.push(node);
    folder.expanded = true;
  }
  if (node) selectedId.value = node.id;
}
const ctxMail = computed(() => {
  const n = ctxTargetId.value ? findNode(tree.value, ctxTargetId.value) : null;
  return n?.type === "mail" ? n.account : null;
});
function mailMenu(run: (id: string) => void) {
  const id = ctxMail.value;
  closeCtxMenu();
  if (id) run(id);
}
const removingMail = ref<string | null>(null);

// Активный (открытый) репозиторий подсвечивается всегда, независимо от
// selectedId: клик по другому узлу лишь выделяет его, но не должен скрывать,
// какой репозиторий сейчас открыт.
function isActiveRepo(node: TreeNode): boolean {
  return node.type === "repo" && !mailActive.value && !!repoPath.value && node.path === repoPath.value;
}

// Активная сетевая операция репозитория (fetch/pull/push) — крутилка со
// стрелкой направления справа от имени узла.
function netOp(path: string) {
  return repoNetworkOps.value.get(path);
}

// --- Double-click: open repo ---
async function openRepoNode(node: TreeNode) {
  if (node.type === "repo") {
    selectedId.value = node.id;
    mailActive.value = false;
    mail.cameFrom.value = null;
    if (node.path !== repoPath.value) await openRepo(node.path);
  }
}

// --- Drag start ---
function onDragStart(e: DragEvent, node: TreeNode) {
  draggedId.value = node.id;
  e.dataTransfer!.effectAllowed = "move";
  e.dataTransfer!.setData("text/plain", node.id);
}

function onDragEnd() {
  draggedId.value = null;
  dropTargetId.value = null;
  dropPosition.value = null;
}

// --- Drag over: compute drop position ---
function onDragOver(e: DragEvent, node: TreeNode) {
  e.preventDefault();
  if (!draggedId.value || draggedId.value === node.id) return;

  // Don't allow dropping a folder into its own descendant
  if (isDescendant(draggedId.value, node.id, tree.value)) return;

  e.dataTransfer!.dropEffect = "move";
  dropTargetId.value = node.id;

  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const y = e.clientY - rect.top;
  const h = rect.height;

  if (node.type === "folder") {
    if (y < h * 0.25) {
      dropPosition.value = "before";
    } else if (y > h * 0.75) {
      dropPosition.value = "after";
    } else {
      dropPosition.value = "inside";
    }
  } else {
    dropPosition.value = y < h / 2 ? "before" : "after";
  }
}

function onDragLeave(_e: DragEvent, node: TreeNode) {
  if (dropTargetId.value === node.id) {
    dropTargetId.value = null;
    dropPosition.value = null;
  }
}

// --- Drop ---
function onDrop(e: DragEvent, targetNode: TreeNode) {
  e.preventDefault();
  if (!draggedId.value || !dropPosition.value) return;
  if (draggedId.value === targetNode.id) return;
  if (isDescendant(draggedId.value, targetNode.id, tree.value)) return;

  const dragged = removeNode(tree.value, draggedId.value);
  if (!dragged) return;

  if (dropPosition.value === "inside" && targetNode.type === "folder") {
    targetNode.children.push(dragged);
    targetNode.expanded = true;
  } else if (dropPosition.value === "before" || dropPosition.value === "after") {
    insertAt(tree.value, targetNode.id, dragged, dropPosition.value);
  }

  applyFolderSort();
  draggedId.value = null;
  dropTargetId.value = null;
  dropPosition.value = null;
}

// --- Drop on root (empty area) ---
function onDropRoot(e: DragEvent) {
  e.preventDefault();
  if (!draggedId.value) return;
  const dragged = removeNode(tree.value, draggedId.value);
  if (dragged) {
    tree.value.push(dragged);
  }
  applyFolderSort();
  draggedId.value = null;
  dropTargetId.value = null;
  dropPosition.value = null;
}

// --- Drop indicator class ---
function dropClass(node: TreeNode) {
  if (dropTargetId.value !== node.id || !dropPosition.value) return {};
  return {
    "drop-before": dropPosition.value === "before",
    "drop-after": dropPosition.value === "after",
    "drop-inside": dropPosition.value === "inside",
  };
}

// --- Context menu ---
const ctxMenu = ref<{ x: number; y: number } | null>(null);
const ctxTargetId = ref<string | null>(null);

watch(tree, saveTree, { deep: true });

function onContextMenu(e: MouseEvent, node?: TreeNode) {
  e.preventDefault();
  ctxMenu.value = { x: e.clientX, y: e.clientY };
  ctxTargetId.value = node?.id ?? null;
}

function closeCtxMenu() {
  ctxMenu.value = null;
  ctxTargetId.value = null;
}

// Кнопка «…» в заголовке панели — то же меню, что по правому клику на пустом месте.
function openPanelMenu(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  ctxMenu.value = { x: rect.left, y: rect.bottom + 2 };
  ctxTargetId.value = null;
}

// Имя узла для шапки контекстного меню (.ctx-header).
const ctxTargetName = computed(() =>
  ctxTargetId.value ? findNode(tree.value, ctxTargetId.value)?.name ?? "" : "",
);

const showAddRepoDialog = ref(false);
const addRepoTargetId = ref<string | null>(null);

function addRepository() {
  addRepoTargetId.value = ctxTargetId.value;
  closeCtxMenu();
  showAddRepoDialog.value = true;
}

const showCloneDialog = ref(false);
const cloneTargetId = ref<string | null>(null);

function cloneRepository() {
  cloneTargetId.value = ctxTargetId.value;
  closeCtxMenu();
  showCloneDialog.value = true;
}

async function confirmClone(url: string, dest: string, name: string) {
  const target = cloneTargetId.value;
  showCloneDialog.value = false;
  cloneTargetId.value = null;

  // Клон может идти минуты — поднимаем нижний порог таймаута до 5 минут.
  const timeoutSecs = Math.max(networkTimeoutSecs.value, 300);
  try {
    await invoke<string>("do_clone", { url, dest, timeoutSecs });
  } catch (e) {
    logError(String(e));
    return;
  }
  selectedId.value = await addRepoToTree(dest, name, target);
}

function findAllRepos(nodes: TreeNode[]): RepoNode[] {
  const result: RepoNode[] = [];
  for (const n of nodes) {
    if (n.type === "repo") result.push(n);
    else if (n.type === "folder") result.push(...findAllRepos(n.children));
  }
  return result;
}

// Добавляет узел репозитория в дерево (в целевую папку targetId или в корень),
// подгружает текущую ветку. Возвращает id добавленного узла или существующего
// при дубликате пути.
async function addRepoToTree(path: string, name: string, targetId: string | null): Promise<string> {
  const existing = findAllRepos(tree.value).find((r) => r.path === path);
  if (existing) return existing.id;

  const id = `r${nextId++}`;
  const node: RepoNode = { id, type: "repo", name, path, branch: "", hasChanges: false };

  // Load branch info
  try {
    const info = await invoke<RepoInfo>("get_repo_info", { repoPath: path });
    node.branch = info.current_branch;
  } catch { /* leave empty */ }

  const target = targetId ? findNode(tree.value, targetId) : null;
  if (target?.type === "folder") {
    target.children.push(node);
    target.expanded = true;
  } else {
    tree.value.push(node);
  }
  return id;
}

async function confirmAddRepository(path: string, name: string, isGitRepo: boolean) {
  const target = addRepoTargetId.value;
  showAddRepoDialog.value = false;
  addRepoTargetId.value = null;

  // Пустая/не-git папка → инициализируем новый репозиторий
  if (!isGitRepo) {
    try {
      await invoke<RepoInfo>("do_init", { path });
    } catch (e) {
      logError(String(e));
      return;
    }
  }

  selectedId.value = await addRepoToTree(path, name, target);

  // Существующий репозиторий → открываем и сразу подтягиваем изменения с
  // remote. Для свежесозданного через init remote'а ещё нет — pull пропускаем.
  if (isGitRepo) emit("repo-added", path);
}

const showAddGroupDialog = ref(false);
const addGroupTargetId = ref<string | null>(null);

const showRenameDialog = ref(false);
const renameTargetId = ref<string | null>(null);

function addGroup() {
  addGroupTargetId.value = ctxTargetId.value;
  closeCtxMenu();
  showAddGroupDialog.value = true;
}

function confirmAddGroup(name: string) {
  const id = `f${nextId++}`;
  const node: FolderNode = { id, type: "folder", name, children: [], expanded: true };
  if (addGroupTargetId.value) {
    const target = findNode(tree.value, addGroupTargetId.value);
    if (target?.type === "folder") {
      target.children.push(node);
      target.expanded = true;
    } else {
      tree.value.push(node);
    }
  } else {
    tree.value.push(node);
  }
  selectedId.value = id;
  applyFolderSort();
  showAddGroupDialog.value = false;
  addGroupTargetId.value = null;
}

// --- Refresh repo info on load ---
async function refreshRepoNodes(nodes: TreeNode[]) {
  for (const n of nodes) {
    if (n.type === "repo" && n.path) {
      try {
        const info = await invoke<RepoInfo>("get_repo_info", { repoPath: n.path });
        n.branch = info.current_branch;
      } catch { /* repo may be gone */ }
    } else if (n.type === "folder") {
      await refreshRepoNodes(n.children);
    }
  }
}

onMounted(() => {
  if (tree.value.length > 0) {
    applyFolderSort();
    refreshRepoNodes(tree.value);
  }
  // Select the active repo in treeview
  if (repoPath.value) {
    const active = findAllRepos(tree.value).find((r) => r.path === repoPath.value);
    if (active) selectedId.value = active.id;
  }
});

// Watch for repo changes from outside (e.g. restoreLastRepo)
watch(repoPath, (path) => {
  if (path) {
    const active = findAllRepos(tree.value).find((r) => r.path === path);
    if (active) selectedId.value = active.id;
  }
});

// Держим ярлык ветки активного репозитория в дереве в актуальном состоянии:
// repoInfo обновляется после checkout/мутаций (refreshInfo), а узел дерева
// иначе показывал бы ветку, загруженную при добавлении/монтировании.
// Следим за парой путь+ветка: при переключении между репозиториями на
// одноимённой ветке (master → master) сама строка ветки не меняется, а
// ярлык нового активного узла может быть устаревшим.
watch(
  () => [repoPath.value, repoInfo.value?.current_branch] as const,
  ([path, branch]) => {
    if (!path || branch == null) return;
    const active = findAllRepos(tree.value).find((r) => r.path === path);
    if (active && active.branch !== branch) active.branch = branch;
  },
);

function deleteNode() {
  if (ctxMail.value) {
    removingMail.value = ctxMail.value;
    closeCtxMenu();
    return;
  }
  if (ctxTargetId.value) {
    const node = findNode(tree.value, ctxTargetId.value);
    const isActiveRepo = node?.type === "repo" && node.path === repoPath.value;
    removeNode(tree.value, ctxTargetId.value);
    if (selectedId.value === ctxTargetId.value) {
      selectedId.value = "";
    }
    if (isActiveRepo) {
      closeRepo();
    }
  }
  closeCtxMenu();
}

function renameNode() {
  const node = findNode(tree.value, ctxTargetId.value || "");
  if (node) {
    renameTargetId.value = ctxTargetId.value;
    closeCtxMenu();
    showRenameDialog.value = true;
  }
}

function confirmRename(newName: string) {
  if (renameTargetId.value) {
    const node = findNode(tree.value, renameTargetId.value);
    if (node) {
      node.name = newName;
      const account = node.type === "mail" ? mail.accountOf(node.account) : undefined;
      if (account) void mail.updateAccount({ ...account, name: newName }).catch((e) => mail.fail(i18n.value.mail.failed.save, e));
      // Rename may change a folder's alphabetical position.
      applyFolderSort();
      // Trigger reactivity
      tree.value = [...tree.value];
      saveTree();
    }
  }
  showRenameDialog.value = false;
  renameTargetId.value = null;
}

function triggerAddRepository() {
  addRepoTargetId.value = selectedId.value;
  showAddRepoDialog.value = true;
}

function triggerAddGroup() {
  addGroupTargetId.value = selectedId.value;
  showAddGroupDialog.value = true;
}

function triggerCloneRepository() {
  cloneTargetId.value = selectedId.value;
  showCloneDialog.value = true;
}

function triggerDeleteNode() {
  if (selectedId.value) {
    ctxTargetId.value = selectedId.value;
    deleteNode();
  }
}

async function registerAndOpenWorktree(path: string) {
  const active = repoPath.value;
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  try {
    const id = await addRepoToTree(path, name, null);
    if (repoPath.value === active) {
      selectedId.value = id;
      await openRepo(path);
    }
  } catch (error) {
    logError(String(error));
  }
}

function unregisterWorktree(path: string) {
  const entry = findAllRepos(tree.value).find((repo) => repo.path === path);
  if (!entry) return;
  removeNode(tree.value, entry.id);
  if (selectedId.value === entry.id) selectedId.value = "";
  if (repoPath.value === path) closeRepo();
  saveTree();
}

defineExpose({
  selectedId,
  registerAndOpenWorktree,
  unregisterWorktree,
  triggerAddRepository,
  triggerCloneRepository,
  triggerAddGroup,
  triggerDeleteNode,
  triggerAddMail: openMailWizard,
});
</script>

<template>
  <div class="repos-panel" @click="closeCtxMenu">
    <div class="panel-title-bar">
      <span class="panel-title">{{ i18n.repos.title }}</span>
      <!-- Опциональные кнопки заголовка (скрыты; включаются скином) -->
      <button
        class="repos-head-btn repos-head-add"
        :title="i18n.sidebar.add"
        :aria-label="i18n.sidebar.add"
        @click.stop="openPanelMenu"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">
          <path d="M8 3v10M3 8h10"/>
        </svg>
      </button>
      <button
        class="repos-head-btn repos-head-more"
        :title="i18n.sidebar.more"
        :aria-label="i18n.sidebar.more"
        @click.stop="openPanelMenu"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
          <path d="M3.5 8h.01M8 8h.01M12.5 8h.01"/>
        </svg>
      </button>
    </div>
    <div
      class="repos-tree"
      @dragover.prevent
      @drop="onDropRoot"
      @selectstart.prevent
      @contextmenu="onContextMenu($event)"
    >
      <!-- Все учётки одной лентой -->
      <div v-if="mailAccounts.length" class="tree-node repo-node mail-node mail-all" :class="{ active: mailActive && !accountFilter }" @click="selectedId = ''; mail.openAccount(null)">
        <MailIcon name="layers" class="mail-node-icon" />
        <span class="node-name">{{ i18n.mail.allInboxes }}</span>
        <span class="mail-node-end"><span v-if="mail.unreadTotal.value" class="mail-count accent">{{ mail.unreadTotal.value }}</span></span>
      </div>
      <!-- Плоский список видимых строк дерева (любая глубина вложенности) -->
      <template v-for="{ node, depth } in visibleRows" :key="node.id">
        <!-- Folder -->
        <div
          v-if="node.type === 'folder'"
          class="tree-node folder-node"
          :class="{ indented: depth > 0, selected: selectedId === node.id, dragging: draggedId === node.id, ...dropClass(node) }"
          draggable="true"
          @dragstart="onDragStart($event, node)"
          @dragend="onDragEnd"
          @dragover="onDragOver($event, node)"
          @dragleave="onDragLeave($event, node)"
          @drop.stop="onDrop($event, node)"
          @click="selectNode(node)"
          @contextmenu.stop="onContextMenu($event, node)"
        >
          <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
          <svg
            class="chevron"
            :class="{ expanded: node.expanded }"
            width="10" height="10" viewBox="0 0 12 12"
            @click.stop="toggleFolder(node)"
          >
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <svg width="14" height="14" viewBox="0 0 16 16" class="folder-icon">
            <path d="M2 4h5l1.5-2H14v10H2V4z" fill="none" stroke="currentColor" stroke-width="1.2"/>
          </svg>
          <span class="node-name">{{ node.name }}</span>
          <span
            class="folder-count"
            :title="i18n.sidebar.repoCount.replace('{n}', String(folderRepoCount(node)))"
          >{{ folderRepoCount(node) }}</span>
        </div>

        <!-- Mail account -->
        <div
          v-else-if="node.type === 'mail'"
          class="tree-node repo-node mail-node"
          :class="{ indented: depth > 0, selected: selectedId === node.id, active: isActiveMail(node), dragging: draggedId === node.id, ...dropClass(node) }"
          :title="mail.accountOf(node.account)?.email"
          draggable="true"
          @dragstart="onDragStart($event, node)"
          @dragend="onDragEnd"
          @dragover="onDragOver($event, node)"
          @dragleave="onDragLeave($event, node)"
          @drop.stop="onDrop($event, node)"
          @click="selectNode(node)"
          @contextmenu.stop="onContextMenu($event, node)"
        >
          <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
          <MailIcon name="mail" class="mail-node-icon" :style="{ color: laneColor(node.account) }" />
          <span class="node-name">{{ node.name }}</span>
          <span class="mail-node-end">
            <span v-if="mailProblem(node.account)" class="mail-node-warn" :title="mailProblem(node.account)"><MailIcon name="alert" :size="13" /></span>
            <span v-if="syncing.has(node.account)" class="mail-spin" :title="i18n.mail.fetching" />
            <span v-else-if="unreadBy.get(node.account)" class="mail-count accent" :title="i18n.mail.unreadCount.replace('{n}', String(unreadBy.get(node.account)))">{{ unreadBy.get(node.account) }}</span>
          </span>
        </div>

        <!-- Repo -->
        <div
          v-else
          class="tree-node repo-node"
          :class="{ indented: depth > 0, selected: selectedId === node.id, active: isActiveRepo(node), dragging: draggedId === node.id, ...dropClass(node) }"
          draggable="true"
          @dragstart="onDragStart($event, node)"
          @dragend="onDragEnd"
          @dragover="onDragOver($event, node)"
          @dragleave="onDragLeave($event, node)"
          @drop.stop="onDrop($event, node)"
          @click="selectNode(node)"
          @dblclick="openRepoNode(node)"
          @contextmenu.stop="onContextMenu($event, node)"
        >
          <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
          <svg width="14" height="14" viewBox="0 0 16 16" class="repo-icon" :class="{ changes: node.hasChanges }">
            <path d="M3 2h10v12H3z" fill="none" stroke="currentColor" stroke-width="1.2"/>
            <path d="M5 5h6M5 8h6M5 11h4" fill="none" stroke="currentColor" stroke-width="1"/>
          </svg>
          <span class="node-name">{{ node.name }}</span>
          <!-- Скобки вокруг ветки рисует CSS (::before/::after), скин может их убрать -->
          <span v-if="node.branch" class="repo-branch">{{ node.branch }}</span>
          <span
            v-if="netOp(node.path)"
            class="net-op"
            :class="netOp(node.path)!.kind"
            :title="netOp(node.path)!.label"
          >
            <svg class="spin" width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
              <path fill-rule="evenodd" clip-rule="evenodd" d="M8 1.5a6.5 6.5 0 1 0 6.5 6.5h-1.5a5 5 0 1 1-5-5V1.5z"/>
            </svg>
            <svg class="dir" width="10" height="10" viewBox="0 0 16 16">
              <path
                v-if="netOp(node.path)!.kind === 'push'"
                d="M8 13V3M4 6.5L8 3l4 3.5"
                fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
              />
              <path
                v-else
                d="M8 3v10M4 9.5L8 13l4-3.5"
                fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
              />
            </svg>
          </span>
          <span v-if="node.path === repoPath && incomingCommits" class="repo-incoming" :title="i18n.settings.incomingCommits">↓{{ incomingCommits }}</span>
          <span v-if="backgroundFetchErrors.has(node.path)" class="repo-fetch-error" :title="i18n.settings.backgroundFetchFailed">!</span>
          <!-- Число изменений рабочей копии — известно только для открытого репозитория -->
          <span
            v-if="isActiveRepo(node) && changesCount"
            class="changes-count"
            :title="i18n.sidebar.changesCount.replace('{n}', String(changesCount))"
          >{{ changesCount }}</span>
          <span v-if="node.hasChanges" class="changes-dot" />
        </div>
      </template>
      <!-- Будущая учётка, пока открыт мастер -->
      <div v-if="wizardOpen" class="tree-node mail-ghost"><MailIcon name="mail" /><span class="node-name">{{ wizardName || i18n.mail.newAccount }}</span></div>
    </div>

    <!-- Context menu -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        class="ctx-menu"
        :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="ctxTargetName" class="ctx-header ctx-header--name">{{ ctxTargetName }}</div>
        <template v-if="ctxMail">
          <button class="ctx-item" @click="mailMenu((id) => mail.sync(id))">{{ i18n.mail.fetchTitle }}</button>
          <button class="ctx-item" @click="mailMenu((id) => { mail.openAccount(id); mail.composeNew(); })">{{ i18n.mail.newLetter }}</button>
          <button class="ctx-item" @click="mailMenu((id) => mail.markAllRead(id))">{{ i18n.mail.markAllRead }}</button>
          <button class="ctx-item" @click="mailMenu((id) => { mail.settingsAccount.value = id; })">{{ i18n.mail.accountSettings }}</button>
          <div class="ctx-separator" />
        </template>
        <button class="ctx-item" @click="addRepository">{{ i18n.repos.addRepository }}</button>
        <button class="ctx-item" @click="cloneRepository">{{ i18n.repos.cloneRepository }}</button>
        <button class="ctx-item" @click="openMailWizard">{{ i18n.mail.addAccount }}</button>
        <button class="ctx-item" @click="addGroup">{{ i18n.repos.addGroup }}</button>
        <button v-if="ctxTargetId" class="ctx-item" @click="renameNode">{{ i18n.repos.rename }}</button>
        <div v-if="ctxTargetId" class="ctx-separator" />
        <button v-if="ctxTargetId" class="ctx-item ctx-danger" @click="deleteNode">{{ ctxMail ? i18n.mail.removeAccount : i18n.repos.delete }}</button>
      </div>
      <div v-if="ctxMenu" class="ctx-backdrop" @click="closeCtxMenu" @contextmenu.prevent="closeCtxMenu" />

      <MailWizard v-if="wizardOpen" :folders="folderOptions" @close="wizardOpen = false" @added="onMailAdded" />
      <ConfirmDialog
        v-if="removingMail"
        danger
        :message="i18n.mail.removeConfirm.replace('{name}', mail.accountOf(removingMail)?.name ?? '')"
        :confirm-label="i18n.mail.removeButton"
        :cancel-label="i18n.mail.cancel"
        :subtitle="mail.accountOf(removingMail)?.email"
        @close="removingMail = null"
        @confirm="mail.removeAccount(removingMail!); removingMail = null"
      />
      <AddGroupDialog
        v-if="showAddGroupDialog"
        @close="showAddGroupDialog = false"
        @confirm="confirmAddGroup"
      />

      <AddRepositoryDialog
        v-if="showAddRepoDialog"
        @close="showAddRepoDialog = false"
        @confirm="confirmAddRepository"
      />

      <CloneRepositoryDialog
        v-if="showCloneDialog"
        @close="showCloneDialog = false"
        @confirm="confirmClone"
      />

      <RenameNodeDialog
        v-if="showRenameDialog && renameTargetId"
        :old-name="findNode(tree, renameTargetId)?.name || ''"
        :node-type="findNode(tree, renameTargetId)?.type === 'folder' ? 'folder' : 'repo'"
        @close="showRenameDialog = false"
        @confirm="confirmRename"
      />
    </Teleport>
  </div>
</template>

<style scoped>
.repos-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.panel-title-bar {
  display: flex;
  align-items: center;
  height: 28px;
  padding: 0 8px;
  background: var(--bg-tertiary);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
  flex-shrink: 0;
}
.repos-tree {
  flex: 1;
  padding: 4px 0;
  overflow-y: auto;
  min-height: 40px;
}

/* --- Tree nodes --- */
.tree-node {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  cursor: grab;
  font-size: var(--font-size-sm);
  user-select: none;
  position: relative;
}
.tree-node:hover {
  background: var(--bg-hover);
}
.tree-node.selected {
  background: var(--bg-surface);
}
/* Неактивные репозитории слегка приглушены */
.repo-node .node-name {
  color: var(--text-secondary);
}
/* Открытый репозиторий: линия слева и жирное имя, фон не фиксируется */
.tree-node.active {
  box-shadow: inset 2px 0 0 var(--accent);
}
.tree-node.active .node-name {
  color: var(--text-primary);
  font-weight: 600;
}
.tree-node.dragging {
  opacity: 0.4;
}
.tree-node.indented {
  padding-left: 28px;
}

/* --- Drop indicators --- */
.tree-node.drop-before::before {
  content: "";
  position: absolute;
  top: -1px;
  left: 4px;
  right: 4px;
  height: 2px;
  background: var(--accent);
  border-radius: 1px;
}
.tree-node.drop-after::after {
  content: "";
  position: absolute;
  bottom: -1px;
  left: 4px;
  right: 4px;
  height: 2px;
  background: var(--accent);
  border-radius: 1px;
}
.tree-node.drop-inside {
  outline: 1.5px solid var(--accent);
  outline-offset: -1.5px;
  border-radius: var(--radius);
}

/* --- Folder --- */
.chevron {
  transition: transform 0.15s;
  flex-shrink: 0;
  cursor: pointer;
}
.chevron.expanded {
  transform: rotate(90deg);
}
.folder-icon {
  color: var(--yellow);
  flex-shrink: 0;
}

/* --- Repo --- */
.repo-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}
.repo-icon.changes {
  color: var(--yellow);
}
.repo-node {
  cursor: pointer;
}
.repo-node:active {
  cursor: grabbing;
}

.node-name {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.repo-branch {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  flex-shrink: 0;
}
/* Скобки вокруг имени ветки — оформление, а не текст: скин может их убрать */
.repo-branch::before {
  content: "(";
}
.repo-branch::after {
  content: ")";
}

/* Отступ для строк глубже первого уровня вложенности */
.tree-indent {
  flex-shrink: 0;
}

/* --- Опциональные хуки: скрыты по умолчанию, скин включает их через
   :root[data-skin="<id>"] .класс { display: … } --- */
.repos-head-btn,
.folder-count,
.changes-count,
.ctx-header {
  display: none;
}

.repo-incoming,
.repo-fetch-error {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  flex-shrink: 0;
}

.repo-fetch-error {
  color: var(--error, #d76262);
  font-weight: 700;
}

.changes-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--yellow);
  flex-shrink: 0;
  margin-left: auto;
}

/* --- Индикатор сетевой операции (справа от имени репозитория) --- */
/* Цвета согласованы с кнопками тулбара: push — исходящий (красный),
   pull/fetch — входящие (зелёный). */
.net-op {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  flex-shrink: 0;
}
.net-op.push {
  color: color-mix(in srgb, var(--red) 75%, var(--text-primary));
}
.net-op.pull {
  color: color-mix(in srgb, var(--green) 75%, var(--text-primary));
}
.net-op.fetch {
  color: color-mix(in srgb, var(--yellow) 80%, var(--text-primary));
}
.net-op .spin {
  animation: net-op-spin 0.8s linear infinite;
}
.net-op .dir {
  flex-shrink: 0;
}
/* Если рядом точка изменений — авто-отступ вправо берёт на себя индикатор */
.net-op ~ .changes-dot {
  margin-left: 6px;
}

@keyframes net-op-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* --- Context menu --- */
.ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 999;
}
.ctx-menu {
  position: fixed;
  z-index: 1000;
  min-width: 160px;
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  padding: 4px 0;
}
.ctx-item {
  display: block;
  width: 100%;
  padding: 6px 12px;
  text-align: left;
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  background: none;
  border: none;
  cursor: pointer;
}
.ctx-item:hover {
  background: var(--bg-hover);
}
.ctx-danger {
  color: var(--red);
}
.ctx-danger:hover {
  background: rgba(243, 139, 168, 0.1);
}
.ctx-separator {
  height: 1px;
  background: var(--border-subtle);
  margin: 4px 0;
}
</style>
