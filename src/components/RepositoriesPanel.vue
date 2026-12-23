<script setup lang="ts">
import { ref, computed, watch, onMounted, nextTick } from "vue";
import { invoke, repoNetworkOps } from "@/composables/useProgress";
import MailIcon from "./mail/MailIcon.vue";
import { useMail, explain } from "@/composables/useMail";
import { useSourceSelection } from "@/composables/useSourceSelection";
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

type TreeNode = RepoNode | FolderNode;

// --- Persistence ---
const TREE_KEY = "gitstream:repo-tree";
const TREE_NEXT_ID_KEY = "gitstream:repo-tree-next-id";

function loadTree(): TreeNode[] {
  try {
    const raw = localStorage.getItem(TREE_KEY);
    // В ранней версии в этом дереве хранились и почтовые узлы.
    // Сами учётки живут отдельно, в mail-accounts.json.
    function repositories(nodes: TreeNode[]): TreeNode[] {
      return nodes.filter(n => n.type === "folder" || n.type === "repo").map(n =>
        n.type === "folder" ? { ...n, children: repositories(n.children) } : n);
    }
    return raw ? repositories(JSON.parse(raw)) : [];
  } catch { return []; }
}

function saveTree() {
  localStorage.setItem(TREE_KEY, JSON.stringify(tree.value));
  localStorage.setItem(TREE_NEXT_ID_KEY, String(nextId));
}

// --- State ---
const { repoPath, repoInfo, openRepo, closeRepo } = useRepo();

const tree = ref<TreeNode[]>(loadTree());

const { selectedId, unavailable, selectRepo, openRepoPath, locateRepo, selectMail, isMailSelected, openMail: openMailbox } =
  useSourceSelection(() => findAllRepos(tree.value));
// Ящики хранятся отдельно. В дерево путей Git их не записываем.
const { mailActive, accounts, accountFilter, unreadTotal, unreadBy, wizardOpen, settingsAccount,
  syncing, syncErrors, loadError, laneColor } = useMail();
const mailExpanded = ref(true);
const mailRootActive = computed(() => mailActive.value && (!accountFilter.value || !mailExpanded.value));
const mailRows = ref<HTMLElement | null>(null);

function showMailRows() {
  mailExpanded.value = true;
  nextTick(() => {
    const rows = mailRows.value;
    if (rows) (rows.querySelector(".active") ?? rows).scrollIntoView({ block: "nearest" });
  });
}
function toggleMailRows() {
  if (mailExpanded.value) mailExpanded.value = false;
  else showMailRows();
}
function openMail(id: string | null) {
  openMailbox(id);
  if (id === null && !mailExpanded.value) showMailRows();
}
watch(mailActive, (active) => {
  if (active) {
    selectedId.value = "";
    showMailRows();
  }
});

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

// Активный (открытый) репозиторий подсвечивается всегда, независимо от
// selectedId: клик по другому узлу лишь выделяет его, но не должен скрывать,
// какой репозиторий сейчас открыт.
function isActiveRepo(node: TreeNode): boolean {
  return !mailActive.value && node.type === "repo" && !!repoPath.value && node.path === repoPath.value;
}

// Активная сетевая операция репозитория (fetch/pull/push) — крутилка со
// стрелкой направления справа от имени узла.
function netOp(path: string) {
  return repoNetworkOps.value.get(path);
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

let nextId = Number(localStorage.getItem(TREE_NEXT_ID_KEY)) || 100;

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

const ctxTarget = computed(() => ctxTargetId.value ? findNode(tree.value, ctxTargetId.value) : null);

function locateTarget() {
  const target = ctxTarget.value;
  closeCtxMenu();
  if (target?.type === "repo") void locateRepo(target);
}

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
    else result.push(...findAllRepos(n.children));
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
      const path = n.path;
      try {
        const info = await invoke<RepoInfo>("get_repo_info", { repoPath: path });
        if (n.path !== path) continue;
        unavailable.value.delete(path);
        n.branch = info.current_branch;
      } catch {
        if (n.path === path) unavailable.value.add(path);
      }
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
  // Показываем активный источник после смены раскладки.
  if (mailActive.value) showMailRows();
  else if (repoPath.value) {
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
    unavailable.value.delete(path);
    const active = findAllRepos(tree.value).find((r) => r.path === path);
    if (active && active.branch !== branch) active.branch = branch;
  },
);

function deleteNode() {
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
  openRepoPath,
  registerAndOpenWorktree,
  unregisterWorktree,
  triggerAddRepository,
  triggerCloneRepository,
  triggerAddGroup,
  triggerDeleteNode,
});
</script>

<template>
  <div class="repos-panel" @click="closeCtxMenu">
    <div class="panel-title-bar">
      <span class="panel-title">{{ i18n.repos.title }}</span>
      <!-- Опциональные кнопки заголовка (скрыты; включаются скином) -->
      <button
        class="repos-head-btn repos-head-add"
        :title="i18n.repos.addRepository"
        :aria-label="i18n.repos.addRepository"
        @click.stop="triggerAddRepository"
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
          @click="selectedId = node.id"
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
          @click="selectRepo(node)"
          @dblclick="openRepoPath(node.path)"
          role="button"
          tabindex="0"
          :aria-current="isActiveRepo(node)"
          :title="unavailable.has(node.path) ? i18n.repos.unavailable + ' — ' + node.path : node.path"
          @keydown.enter.prevent="openRepoPath(node.path)"
          @keydown.space.prevent="openRepoPath(node.path)"
          @contextmenu.stop="onContextMenu($event, node)"
        >
          <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
          <svg width="14" height="14" viewBox="0 0 16 16" class="repo-icon" :class="{ changes: node.hasChanges }">
            <path d="M3 2h10v12H3z" fill="none" stroke="currentColor" stroke-width="1.2"/>
            <path d="M5 5h6M5 8h6M5 11h4" fill="none" stroke="currentColor" stroke-width="1"/>
          </svg>
          <span class="node-name">{{ node.name }}</span>
          <!-- Скобки вокруг ветки рисует CSS (::before/::after), скин может их убрать -->
          <span v-if="unavailable.has(node.path)" class="source-error" role="img" :aria-label="i18n.repos.unavailable">
            <MailIcon name="alert" :size="13" />
          </span>
          <span v-else-if="node.branch" class="repo-branch">{{ node.branch }}</span>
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

      <div class="mail-sticky">
        <div class="tree-node mail-source mail-root" :class="{ active: mailRootActive, selected: isMailSelected(null, mailRootActive) }"
          @contextmenu.stop.prevent>
          <button v-if="accounts.length" type="button" class="source-action" :aria-expanded="mailExpanded"
            :aria-label="i18n.mail.filterAccounts" @click="toggleMailRows">
            <MailIcon :name="mailExpanded ? 'down' : 'right'" :size="11" />
          </button>
          <button type="button" class="source-open" :aria-current="mailRootActive" :title="i18n.mail.allInboxes"
            @click="selectMail(null)" @dblclick="openMail(null)"
            @keydown.enter.prevent="openMail(null)" @keydown.space.prevent="openMail(null)">
            <MailIcon name="mail" :size="15" class="source-envelope" />
            <span class="node-name">Email</span>
            <span v-if="unreadTotal" class="mail-count accent">{{ unreadTotal }}</span>
          </button>
          <button type="button" class="source-action" :title="i18n.mail.addAccount" :aria-label="i18n.mail.addAccount" @click="wizardOpen = true">
            <MailIcon name="plus" :size="14" />
          </button>
        </div>
      </div>
      <div v-if="mailExpanded && accounts.length" ref="mailRows">
        <div v-for="a in accounts" :key="a.id" class="tree-node mail-source indented"
          :class="{ active: mailActive && accountFilter?.has(a.id), selected: isMailSelected(a.id, mailActive && accountFilter?.has(a.id)) }"
          @contextmenu.stop.prevent="settingsAccount = a.id">
          <button type="button" class="source-open" :title="a.email" :aria-current="mailActive && accountFilter?.has(a.id)"
            @click="selectMail(a.id)" @dblclick="openMail(a.id)"
            @keydown.enter.prevent="openMail(a.id)" @keydown.space.prevent="openMail(a.id)">
            <span class="mail-dot" :style="{ background: laneColor(a.id) }" />
            <span class="node-name">{{ a.name }}</span>
            <span v-if="syncing.has(a.id)" class="mail-spin" :title="i18n.mail.fetching" />
            <span v-else-if="syncErrors.has(a.id)" class="source-error" :title="explain(syncErrors.get(a.id)!)"><MailIcon name="alert" :size="13" /></span>
            <span v-else-if="unreadBy.get(a.id)" class="mail-count">{{ unreadBy.get(a.id) }}</span>
          </button>
          <button type="button" class="source-action" :title="i18n.mail.accountSettings" :aria-label="i18n.mail.accountSettings + ' ' + a.email" @click="settingsAccount = a.id">
            <MailIcon name="settings" :size="13" />
          </button>
        </div>
      </div>
      <div v-if="loadError" class="mail-note bad">{{ loadError }}</div>
    </div>

    <!-- Context menu -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        class="ctx-menu"
        :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="ctxTarget" class="ctx-header ctx-header--name">{{ ctxTarget.name }}</div>
        <button v-if="ctxTarget?.type === 'repo' && unavailable.has(ctxTarget.path)" class="ctx-item"
          @click="locateTarget">{{ i18n.repos.locate }}</button>
        <button class="ctx-item" @click="addRepository">{{ i18n.repos.addRepository }}</button>
        <button class="ctx-item" @click="cloneRepository">{{ i18n.repos.cloneRepository }}</button>
        <button class="ctx-item" @click="addGroup">{{ i18n.repos.addGroup }}</button>
        <button v-if="ctxTargetId" class="ctx-item" @click="renameNode">{{ i18n.repos.rename }}</button>
        <div v-if="ctxTargetId" class="ctx-separator" />
        <button v-if="ctxTargetId" class="ctx-item ctx-danger" @click="deleteNode">{{ i18n.repos.delete }}</button>
      </div>
      <div v-if="ctxMenu" class="ctx-backdrop" @click="closeCtxMenu" @contextmenu.prevent="closeCtxMenu" />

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
        :node-type="findNode(tree, renameTargetId)?.type === 'repo' ? 'repo' : 'folder'"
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
  scroll-padding-block: 30px;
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

/* Почтовые источники используют размеры и подсветку строк текущего скина. */
.tree-node.mail-source {
  cursor: default;
  gap: 3px;
  padding-block: 0;
  min-height: 22px;
}
/* При длинном списке репозиториев вход в почту остаётся видимым. */
.mail-sticky {
  position: sticky;
  bottom: 0;
  top: 0;
  z-index: 1;
  background-color: var(--bg-secondary);
}
.source-open, .source-action {
  display: flex;
  align-items: center;
  align-self: stretch;
  min-width: 0;
  background: none;
  border: 0;
  padding: 0;
  font: inherit;
  color: var(--text-secondary);
  cursor: pointer;
}
.source-open { flex: 1; gap: 6px; text-align: left; }
.source-open .node-name { margin-right: auto; }
.source-action { width: 18px; justify-content: center; flex-shrink: 0; color: var(--text-muted); }
.source-action:first-child { width: 11px; color: var(--text-secondary); }
.source-action:hover, .source-envelope { color: var(--accent); }
.source-error { color: var(--red); }
.source-open:focus-visible, .source-action:focus-visible, .repo-node:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: -1px;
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
