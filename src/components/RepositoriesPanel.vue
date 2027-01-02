<script setup lang="ts">
import { ref, computed, watch, onMounted, nextTick, useId } from "vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { invoke, repoNetworkOps } from "@/composables/useProgress";
import type { SqlNavigationAction } from "@/composables/useSqlSources";
import SqlSourceNavigator from "./sql/SqlSourceNavigator.vue";
import { matchesSqlObject } from "@/composables/sqlCatalog";
import SqlEngineIcon from "./sql/SqlEngineIcon.vue";
import LoadingSpinner from "./LoadingSpinner.vue";
import MailIcon from "./mail/MailIcon.vue";
import MailCount from "./mail/MailCount.vue";
import { useMail, explain } from "@/composables/useMail";
import { useSourceSelection } from "@/composables/useSourceSelection";
import { useRepoTabs } from "@/composables/useRepoTabs";
import { useRepo } from "@/composables/useRepo";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import { loadSources, reconcileMail, removeLinkedWorktreeSources, type RepoNode, type FolderNode, type SqlNode, type TreeNode } from "@/utils/sourceTree";
import { removeSqlPassword, sqlEngineNames, useSqlSources } from "@/composables/useSqlSources";
import { forgetSqlWorkspace, findSqlWorkspace, resetSqlConnection, sqlConnectionRetrying } from "@/composables/useSqlWorkspace";
import { useSqlLog } from "@/composables/useSqlLog";
import SqlSettingsDialog from "./sql/SqlSettingsDialog.vue";
import ConfirmDialog from "./dialogs/ConfirmDialog.vue";
import type { RepoInfo } from "@/types";
import { useSettings } from "@/composables/useSettings";
import { logError } from "@/composables/useProgress";
import AddGroupDialog from "@/components/dialogs/AddGroupDialog.vue";
import AddRepositoryDialog from "@/components/dialogs/AddRepositoryDialog.vue";
import CloneRepositoryDialog from "@/components/dialogs/CloneRepositoryDialog.vue";
import RenameNodeDialog from "@/components/dialogs/RenameNodeDialog.vue";

const { i18n } = useI18n();
const { networkTimeoutSecs } = useSettings();
const { activeSql, sqlSettings, sqlRemoving, sqlModalBusy, sqlNavigation, sqlTreeExpanded, sqlTreeFilter, sqlTreeSearch } = useSqlSources();
const sqlActionsPrefix = useId();
const sqlActionsId = (id: string) => `${sqlActionsPrefix}-sql-actions-${id}`;

defineProps<{
  backgroundFetchErrors: Set<string>;
  incomingCommits: number;
}>();

const emit = defineEmits<{
  // Добавлен новый существующий репозиторий — App откроет его и сделает pull.
  "repo-added": [path: string];
}>();

// --- Persistence ---
const TREE_KEY = "gitstream:repo-tree";
const TREE_NEXT_ID_KEY = "gitstream:repo-tree-next-id";

function loadTree(): TreeNode[] {
  try {
    return loadSources(localStorage.getItem(TREE_KEY));
  } catch { return []; }
}

function saveTree() {
  localStorage.setItem(TREE_KEY, JSON.stringify(tree.value));
  localStorage.setItem(TREE_NEXT_ID_KEY, String(nextId));
}

// --- State ---
const { repoPath, repoInfo, rememberLastWorktreeParent, closeRepo } = useRepo();
const { closeTab, renameTab } = useRepoTabs();

const tree = ref<TreeNode[]>(loadTree());

const { activeSource, selectedId, unavailable, selectRepo, openRepoPath, openWorktreePath, locateRepo, selectMail, selectSql, recoverRemovedWorktree } =
  useSourceSelection(() => findAllRepos(tree.value));
const { mailActive, accounts, accountsReady, accountOf, accountFilter, inboxCount, showWizard, newMailbox, settingsAccount,
  syncing, syncErrors, loadError, laneColor, updateAccount, removeAccount, fail } = useMail();
const removing = ref<string | null>(null);
const activeAccount = computed(() => mailActive.value && accountFilter.value?.size === 1 ? [...accountFilter.value][0] : null);
const treeElement = ref<HTMLElement | null>(null);
function revealMailbox() {
  const account = activeAccount.value;
  if (!account) return;
  function reveal(nodes: TreeNode[]): boolean {
    return nodes.some(n => {
      if (n.type === "folder" && reveal(n.children)) {
        n.expanded = true;
        return true;
      }
      return n.type === "mail" && n.account === account;
    });
  }
  reveal(tree.value);
  nextTick(() => treeElement.value?.querySelector(".mail-source.active")?.scrollIntoView({ block: "nearest" }));
}
watch([mailActive, activeAccount], () => {
  if (!mailActive.value) return;
  selectedId.value = "";
  revealMailbox();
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

const sqlNodes = computed(() => {
  const sources: SqlNode[] = [];
  function walk(nodes: TreeNode[]) {
    for (const candidate of nodes) {
      if (candidate.type === "sql") sources.push(candidate);
      else if (candidate.type === "folder") walk(candidate.children);
    }
  }
  walk(tree.value);
  return sources;
});

function matchingCatalog(node: SqlNode, query: string) {
  return !!query && !!findSqlWorkspace(node.id)?.objects.some(object => matchesSqlObject(object, query));
}

function sqlSourceLoading(id: string) {
  const state = findSqlWorkspace(id);
  return state && (state.connectRequest || (activeSql.value?.id === id && sqlConnectionRetrying(state)));
}

const visibleRows = computed<TreeRow[]>(() => {
  const out: TreeRow[] = [];
  const query = sqlTreeFilter.value.trim().toLocaleLowerCase();

  function walk(nodes: TreeNode[], depth: number, includeAll: boolean) {
    for (const node of nodes) {
      const match = includeAll || node.name.toLocaleLowerCase().includes(query)
        || (node.type === "sql" && sqlEngineNames[node.profile.engine].toLowerCase().includes(query));
      const index = out.length;
      if (node.type === "folder" && (node.expanded || query)) walk(node.children, depth + 1, match);
      if (match || out.length > index || (node.type === "sql" && (
        node.id === activeSql.value?.id || sqlTreeExpanded.value.has(node.id) || matchingCatalog(node, query)
      ))) out.splice(index, 0, { node, depth });
    }
  }

  walk(tree.value, 0, !query);
  return out;
});

function expandPath(id: string, nodes = tree.value): boolean {
  return nodes.some(candidate => {
    if (candidate.id === id) return true;
    if (candidate.type !== "folder" || !expandPath(id, candidate.children)) return false;
    candidate.expanded = true;
    return true;
  });
}

function activateSql(node: SqlNode) {
  expandPath(node.id);
  sqlTreeExpanded.value.add(node.id);
  if (sqlNavigation.value && sqlNavigation.value.source !== node.id) sqlNavigation.value = undefined;
  selectSql(node);
  nextTick(() => treeElement.value?.querySelector(".sql-source.active")?.scrollIntoView({ block: "nearest" }));
}

function toggleSqlTree(node: SqlNode) {
  if (!sqlTreeExpanded.value.delete(node.id)) sqlTreeExpanded.value.add(node.id);
}

function navigateSqlObject(node: SqlNode, action: SqlNavigationAction) {
  activateSql(node);
  sqlNavigation.value = { source: node.id, action };
}

function collapseSources() {
  sqlTreeFilter.value = "";
  sqlTreeExpanded.value.clear();
  function collapse(nodes: TreeNode[]) {
    for (const node of nodes) if (node.type === "folder") {
      node.expanded = false;
      collapse(node.children);
    }
  }
  collapse(tree.value);
}

function revealSource() {
  sqlTreeFilter.value = "";
  if (activeSql.value) activateSql(activeSql.value);
  else if (mailActive.value) revealMailbox();
  else if (activeSource.value) {
    expandPath(activeSource.value.id);
    nextTick(() => treeElement.value?.querySelector(".repo-node.active")?.scrollIntoView({ block: "nearest" }));
  }
}

// Число изменённых файлов рабочей копии открытого репозитория (.changes-count).
const { files } = useFiles();
const changesCount = computed(() => files.value.filter((f) => f.staged !== "unchanged").length);

// --- Toggle folder ---
function toggleFolder(node: FolderNode) {
  node.expanded = !node.expanded;
}

// При выборе папки оставляем подсветку открытого репозитория.
function isActiveRepo(node: TreeNode): boolean {
  return !mailActive.value && !activeSql.value && node === activeSource.value;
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
  if (!draggedId.value || !dropPosition.value || dropTargetId.value !== targetNode.id) return;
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

  onDragEnd();
}

// --- Drop on root (empty area) ---
function onDropRoot(e: DragEvent) {
  e.preventDefault();
  if (!draggedId.value) return;
  const dragged = removeNode(tree.value, draggedId.value);
  if (dragged) {
    tree.value.push(dragged);
  }
  onDragEnd();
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
const ctxMenu = ref<{ x: number; y: number; adding?: boolean } | null>(null);
const ctxTargetId = ref<string | null>(null);
const menuElement = useMenuPosition(ctxMenu);

let nextId = Number(localStorage.getItem(TREE_NEXT_ID_KEY)) || 100;

const legacyWorktrees = removeLinkedWorktreeSources(tree.value);
for (const node of legacyWorktrees) rememberLastWorktreeParent(node.path, node.worktreeParent);
if (legacyWorktrees.length) saveTree();

watch(tree, saveTree, { deep: true });
watch([accountsReady, accounts], () => {
  if (!accountsReady.value) return;
  reconcileMail(tree.value, accounts.value, newMailbox.value);
  if (newMailbox.value && accountOf(newMailbox.value.account)) newMailbox.value = null;
}, { immediate: true });

function addMailbox() {
  showWizard(ctxTarget.value?.type === "folder" ? ctxTarget.value.id : null);
  closeCtxMenu();
}
function addSql() {
  sqlSettings.value = { folder: ctxTarget.value?.type === "folder" ? ctxTarget.value.id : undefined };
  closeCtxMenu();
}

function editSql(node: SqlNode) {
  sqlSettings.value = { node };
  closeCtxMenu();
}

function saveSql(node: SqlNode) {
  const prior = findNode(tree.value, node.id);
  if (prior?.type === "sql") {
    resetSqlConnection(node.id);
    Object.assign(prior, node);
    if (activeSql.value?.id === node.id) activeSql.value = { ...prior };
  } else {
    const folderId = sqlSettings.value?.folder;
    const target = folderId ? findNode(tree.value, folderId) : null;
    if (target?.type === "folder") {
      target.children.push(node);
      target.expanded = true;
    } else {
      tree.value.push(node);
    }
  }
  sqlSettings.value = null;
}

async function confirmRemoveSql() {
  const node = sqlRemoving.value;
  if (!node || sqlModalBusy.value) return;
  sqlModalBusy.value = true;
  try {
    await removeSqlPassword(node.profile);
    forgetSqlWorkspace(node.id);
    sqlTreeExpanded.value.delete(node.id);
    removeNode(tree.value, node.id);
    if (activeSql.value?.id === node.id) activeSql.value = null;
    if (selectedId.value === node.id) selectedId.value = "";
    sqlRemoving.value = null;
  } catch (error) {
    useSqlLog(node.id).notify({ kind: "error", title: i18n.value.sql.remove, text: String(error) });
  } finally {
    sqlModalBusy.value = false;
  }
}

function editMailbox(id: string) {
  closeCtxMenu();
  settingsAccount.value = id;
}
function confirmRemove() {
  if (removing.value) void removeAccount(removing.value);
  removing.value = null;
}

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
function openPanelMenu(e: MouseEvent, selected = false) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  ctxMenu.value = { x: rect.left, y: rect.bottom + 2, adding: selected };
  ctxTargetId.value = selected && findNode(tree.value, selectedId.value)?.type === "folder" ? selectedId.value : null;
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

  emit("repo-added", path);
}

const showAddGroupDialog = ref(false);
const addGroupTargetId = ref<string | null>(null);

const showRenameDialog = ref(false);
const renameTargetId = ref<string | null>(null);
const renameTarget = computed(() => {
  const node = renameTargetId.value ? findNode(tree.value, renameTargetId.value) : null;
  return node?.type === "sql" ? null : node;
});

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
  showAddGroupDialog.value = false;
  addGroupTargetId.value = null;
}

// --- Refresh repo info on load ---
async function refreshRepoNodes() {
  for (const node of findAllRepos(tree.value)) {
    const path = node.path;
    try {
      const info = await invoke<RepoInfo>("get_repo_info", { repoPath: path });
      if (node.path !== path) continue;
      unavailable.value.delete(path);
      node.branch = info.current_branch;
    } catch {
      if (node.path !== path) continue;
      unavailable.value.add(path);
      await recoverRemovedWorktree(path, removeRepoNode, false);
    }
  }
}

onMounted(() => {
  if (repoPath.value) void refreshRepoNodes();
  // Показываем активный источник после смены раскладки.
  if (mailActive.value) revealMailbox();
});

watch(activeSource, (node) => {
  if (!mailActive.value && !activeSql.value && node) selectedId.value = node.id;
}, { immediate: true });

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
    if (node?.type === "mail") {
      removing.value = node.account;
      closeCtxMenu();
      return;
    }
    if (node?.type === "sql") {
      sqlRemoving.value = node;
      closeCtxMenu();
      return;
    }
    const closesRepo = !!node && node === activeSource.value;
    removeNode(tree.value, ctxTargetId.value);
    // Удаление папки не должно удалять учётки или скрывать их до перезапуска.
    if (node?.type === "folder") {
      function restoreAccounts(group: FolderNode) {
        for (const child of group.children) {
          if (child.type === "folder") restoreAccounts(child);
          if (child.type === "mail" || child.type === "sql") tree.value.push(child);
        }
      }
      restoreAccounts(node);
    }
    if (selectedId.value === ctxTargetId.value) {
      selectedId.value = "";
    }
    if (node?.type === "repo") closeTab(node.path);
    if (closesRepo) {
      if (repoPath.value) closeTab(repoPath.value);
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
    if (node?.type === "mail") {
      const account = accountOf(node.account);
      if (account) void updateAccount({ ...account, name: newName }).catch(e => fail(i18n.value.mail.failed.save, e));
    } else if (node) {
      node.name = newName;
      if (node.type === "repo") renameTab(node.path, newName);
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

async function openWorktree(path: string) {
  try {
    await openWorktreePath(path);
  } catch (error) {
    logError(String(error));
  }
}

function removeRepoNode(node: { id: string }) {
  removeNode(tree.value, node.id);
}

function recoverWorktreeSource(path: string, canSwitch?: () => boolean, restoredParent?: string | null) {
  return recoverRemovedWorktree(path, removeRepoNode, true, canSwitch, restoredParent);
}

function unregisterWorktree(path: string) {
  closeTab(path);
  if (repoPath.value === path) closeRepo();
  const entry = findAllRepos(tree.value).find((repo) => repo.path === path);
  if (!entry) return;
  removeNode(tree.value, entry.id);
  if (selectedId.value === entry.id) selectedId.value = "";
  saveTree();
}

defineExpose({
  selectedId,
  sqlNodes,
  activateSql,
  openRepoPath,
  nameForPath: (path: string) => findAllRepos(tree.value).find(repo => repo.path === path)?.name,
  refreshRepoNodes,
  recoverWorktreeSource,
  openWorktree,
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
      <button v-if="sqlNodes.length" class="repos-head-btn" :title="i18n.sqlConsole.findSource"
        :aria-label="i18n.sqlConsole.findSource" @click="revealSource"><MailIcon name="target" /></button>
      <button v-if="sqlNodes.length" class="repos-head-btn" :title="i18n.sqlConsole.collapse"
        :aria-label="i18n.sqlConsole.collapse" @click="collapseSources"><MailIcon name="collapse" /></button>
      <button
        class="repos-head-btn repos-head-add"
        v-tooltip="i18n.mail.addSource"
        :aria-label="i18n.mail.addSource"
        @click.stop="openPanelMenu($event, true)"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">
          <path d="M8 3v10M3 8h10"/>
        </svg>
      </button>
      <button
        class="repos-head-btn repos-head-more"
        v-tooltip="i18n.sidebar.more"
        :aria-label="i18n.sidebar.more"
        @click.stop="openPanelMenu"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
          <path d="M3.5 8h.01M8 8h.01M12.5 8h.01"/>
        </svg>
      </button>
    </div>
    <form v-if="sqlNodes.length" class="source-search" @submit.prevent="sqlTreeSearch++">
      <MailIcon name="search" />
      <input v-model="sqlTreeFilter" type="search" :placeholder="i18n.sqlConsole.searchTree"
        :aria-label="i18n.sqlConsole.searchTree" @keydown.esc.stop="sqlTreeFilter = ''" />
      <button v-if="sqlTreeFilter" type="button" class="toolbar-btn" :title="i18n.sqlConsole.clear"
        :aria-label="i18n.sqlConsole.clear" @click="sqlTreeFilter = ''"><MailIcon name="x" /></button>
    </form>
    <div
      ref="treeElement" class="repos-tree" :class="{ reordering: !!draggedId }"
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
          <MailIcon name="custom" class="folder-icon" />
          <span class="node-name">{{ node.name }}</span>
        </div>

        <!-- Repo -->
        <div
          v-else-if="node.type === 'repo'"
          class="tree-node repo-node source-node"
          :class="{ indented: depth > 0, selected: selectedId === node.id, active: isActiveRepo(node), dragging: draggedId === node.id, ...dropClass(node) }"
          draggable="true"
          @dragstart="onDragStart($event, node)"
          @dragend="onDragEnd"
          @dragover="onDragOver($event, node)"
          @dragleave="onDragLeave($event, node)"
          @drop.stop="onDrop($event, node)"
          @click="$event.detail <= 1 && selectRepo(node)"
          role="button"
          tabindex="0"
          :aria-current="isActiveRepo(node)"
          :title="unavailable.has(node.path) ? i18n.repos.unavailable + ' — ' + node.path : node.path"
          @keydown.enter.prevent="selectRepo(node)"
          @keydown.space.prevent="selectRepo(node)"
          @contextmenu.stop="onContextMenu($event, node)"
        >
          <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
          <MailIcon name="repo" class="repo-icon" :class="{ changes: node.hasChanges }" />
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

        <template v-else-if="node.type === 'sql'">
          <div class="tree-node sql-source source-node"
            :class="{ indented: depth > 0, selected: selectedId === node.id, active: activeSql?.id === node.id,
              dragging: draggedId === node.id, ...dropClass(node) }"
            :data-engine="node.profile.engine" draggable="true"
            @dragstart="onDragStart($event, node)" @dragend="onDragEnd"
            @dragover="onDragOver($event, node)" @dragleave="onDragLeave($event, node)" @drop.stop="onDrop($event, node)"
            @click="activateSql(node)" @contextmenu.stop="onContextMenu($event, node)">
            <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
            <button type="button" class="sql-disclosure" :aria-label="i18n.sqlConsole.expand + ' · ' + node.name"
              :aria-expanded="sqlTreeExpanded.has(node.id)" @click.stop="toggleSqlTree(node)">
              <MailIcon name="right" :size="12" />
            </button>
            <button type="button" class="sql-source-select" :aria-current="activeSql?.id === node.id" :title="node.name"
              @click.stop="activateSql(node)">
              <SqlEngineIcon :engine="node.profile.engine" />
              <span class="node-name">{{ node.name }}</span>
              <span class="sql-source-kind">{{ sqlEngineNames[node.profile.engine] }}</span>
              <LoadingSpinner v-if="sqlSourceLoading(node.id)" class="sql-source-loading"
                :label="findSqlWorkspace(node.id)?.connected ? i18n.sql.running : i18n.sql.testing" />
              <span v-else-if="findSqlWorkspace(node.id)?.connected" class="sql-source-connected" :title="i18n.sql.connected" :aria-label="i18n.sql.connected" />
            </button>
            <div :id="sqlActionsId(node.id)" class="sql-source-actions" @click.stop @contextmenu.stop />
          </div>
          <div v-if="sqlTreeExpanded.has(node.id) || matchingCatalog(node, sqlTreeFilter.trim().toLocaleLowerCase())"
            :data-source="node.id" class="sql-source-objects" :style="{ '--schema-indent': (depth + 1) * INDENT_STEP + 'px' }" @contextmenu.stop>
            <SqlSourceNavigator :key="node.id" :node="node" :actions-id="sqlActionsId(node.id)" :active="activeSql?.id === node.id"
              :opened="sqlTreeExpanded.has(node.id)"
              @navigate="navigateSqlObject(node, $event)" />
          </div>
        </template>

        <div v-else class="tree-node mail-source source-node"
          :class="{ indented: depth > 0, selected: !selectedId && activeAccount === node.account,
            active: activeAccount === node.account, dragging: draggedId === node.id, ...dropClass(node) }"
          draggable="true" role="button" tabindex="0"
          v-tooltip="accountOf(node.account)?.email" :aria-current="activeAccount === node.account"
          @dragstart="onDragStart($event, node)" @dragend="onDragEnd"
          @dragover="onDragOver($event, node)" @dragleave="onDragLeave($event, node)" @drop.stop="onDrop($event, node)"
          @click="selectMail(node.account)"
          @keydown.enter.prevent="selectMail(node.account)" @keydown.space.prevent="selectMail(node.account)"
          @contextmenu.stop="onContextMenu($event, node)">
          <span v-if="depth > 1" class="tree-indent" :style="{ width: (depth - 1) * INDENT_STEP + 'px' }" />
          <MailIcon name="mail" :size="14" :style="{ color: laneColor(node.account) }" />
          <span class="node-name">{{ node.name }}</span>
          <span v-if="syncing.has(node.account)" class="mail-spin" :title="i18n.mail.fetching" />
          <span v-else-if="syncErrors.has(node.account)" class="source-error" :title="explain(syncErrors.get(node.account)!)"><MailIcon name="alert" :size="13" /></span>
          <MailCount class="repo-incoming" :count="inboxCount(node.account)" />
        </div>
      </template>
      <div v-if="loadError" class="mail-note bad">{{ loadError }}</div>
    </div>

    <!-- Context menu -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        ref="menuElement" class="ctx-menu"
        :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="ctxTarget" class="ctx-header ctx-header--name">
          <MailIcon :name="ctxTarget.type === 'folder' ? 'custom' : ctxTarget.type === 'sql' ? 'database' : ctxTarget.type" />{{ ctxTarget.name }}
        </div>
        <button class="ctx-item" @click="addGroup">
          <MailIcon name="custom" />{{ i18n.repos.addGroup }}
        </button>
        <div class="ctx-separator" role="separator" />
        <button v-if="ctxTarget?.type === 'repo' && unavailable.has(ctxTarget.path)" class="ctx-item" @click="locateTarget">
          <MailIcon name="search" />{{ i18n.repos.locate }}
        </button>
        <button v-if="ctxTarget?.type === 'mail'" class="ctx-item" v-tooltip="i18n.mail.accountSettingsTitle" @click="editMailbox(ctxTarget.account)">
          <MailIcon name="settings" />{{ i18n.mail.accountSettings }}
        </button>
        <button v-if="ctxTarget?.type === 'sql'" class="ctx-item" @click="editSql(ctxTarget)">
          <MailIcon name="settings" />{{ i18n.sql.settings }}
        </button>
        <button class="ctx-item" @click="addRepository">
          <MailIcon name="repo" />{{ i18n.repos.addRepository }}
        </button>
        <button class="ctx-item" @click="cloneRepository">
          <MailIcon name="fetch" />{{ i18n.repos.cloneRepository }}
        </button>
        <button class="ctx-item" v-tooltip="i18n.mail.addTitle" @click="addMailbox">
          <MailIcon name="mail" />{{ i18n.mail.addAccount }}
        </button>
        <button class="ctx-item" @click="addSql">
          <MailIcon name="database" />{{ i18n.sql.add }}
        </button>
        <template v-if="ctxTargetId && !ctxMenu.adding">
          <button v-if="ctxTarget?.type !== 'sql'" class="ctx-item" @click="renameNode">
            <MailIcon name="pen" />{{ i18n.repos.rename }}
          </button>
          <div class="ctx-separator" />
          <button class="ctx-item ctx-danger" @click="deleteNode">
            <MailIcon name="trash" />{{ ctxTarget?.type === 'mail' ? i18n.mail.removeAccount : ctxTarget?.type === 'sql' ? i18n.sql.remove : i18n.repos.delete }}
          </button>
        </template>
      </div>
      <div v-if="ctxMenu" class="ctx-backdrop" @click="closeCtxMenu" @contextmenu.prevent="closeCtxMenu" />

      <ConfirmDialog v-if="removing" danger :message="i18n.mail.removeConfirm.replace('{name}', accountOf(removing)?.name ?? '')"
        :confirm-label="i18n.mail.removeButton" :subtitle="accountOf(removing)?.email"
        @keydown.esc="removing = null" @close="removing = null" @confirm="confirmRemove" />
      <SqlSettingsDialog v-if="sqlSettings" :node="sqlSettings.node" @close="sqlSettings = null" @save="saveSql" />
      <ConfirmDialog v-if="sqlRemoving" danger focus-cancel :confirm-disabled="sqlModalBusy"
        :message="i18n.sql.removeConfirm.replace('{name}', sqlRemoving.name)" :confirm-label="i18n.sql.remove"
        @close="!sqlModalBusy && (sqlRemoving = null)" @confirm="confirmRemoveSql" />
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
        v-if="showRenameDialog && renameTarget"
        :old-name="renameTarget.name"
        :node-type="renameTarget.type"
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

.repos-tree {
  flex: 1;
  padding: 4px 0;
  overflow-y: auto;
  scroll-padding-block: 30px;
  min-height: 40px;
  container-type: inline-size;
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
/* Неактивные источники слегка приглушены */
.source-node .node-name {
  color: var(--text-secondary);
}
/* Открытый источник: линия слева и жирное имя, фон не фиксируется */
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
/* При переходе с текста на край строки не теряем цель перетаскивания. */
.repos-tree.reordering .tree-node > *,
.tree-node.drop-before::before,
.tree-node.drop-after::after {
  pointer-events: none;
}
.tree-node.indented {
  padding-left: 28px;
}

.sql-source-kind {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mail-source .node-name { margin-right: auto; }
.mail-source .mi { flex-shrink: 0; }
.source-error { color: var(--red); }
.source-node:focus-visible {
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
.source-node {
  cursor: pointer;
}
.source-node:active {
  cursor: grabbing;
}

.node-name {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.repo-branch,
.sql-source-kind {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
}
.repo-branch {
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

.repos-head-add {
  display: inline-flex;
  margin-left: auto;
  padding: 3px;
  background: transparent;
  border: 0;
  color: var(--text-secondary);
  cursor: pointer;
}
.repos-head-add:hover { color: var(--accent); }

/* --- Опциональные хуки: скрыты по умолчанию, скин включает их через
   :root[data-skin="<id>"] .класс { display: … } --- */
.repos-head-more,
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
  max-height: calc(100vh - 8px);
  overflow-y: auto;
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
  padding: 4px 0;
}
.ctx-header .mi {
  margin: 0 8px 0 4px;
  vertical-align: middle;
}
.ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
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
.source-search { display: flex; align-items: center; gap: 5px; margin: 4px 7px; padding: 2px 6px; border: 1px solid var(--border); border-radius: var(--radius); color: var(--text-secondary); }
.source-search input { flex: 1; min-width: 0; height: 22px; background: transparent; border: none; font-size: var(--font-size-xs); color: var(--text-primary); }
.source-search:focus-within { border-color: var(--accent); }
.source-search input::-webkit-search-cancel-button { display: none; }
.sql-source-select { display: flex; align-items: center; min-width: 0; overflow: hidden; gap: 6px; text-align: left; flex: 1; color: inherit; }
.sql-source .tree-indent { max-width: max(0px, calc(100% - 110px)); }
.sql-source-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
  max-width: 55%;
  margin-inline-end: 8px;
}
.sql-source-actions:empty { display: none; }
.sql-disclosure { display: grid; place-items: center; flex: 0 0 14px; color: var(--text-secondary); }
.sql-disclosure[aria-expanded="true"] .mi { transform: rotate(90deg); }
.sql-source:not(.active) .sql-source-select .node-name { color: inherit; }
.sql-source-connected { flex: 0 0 6px; height: 6px; border-radius: 50%; background: var(--green); }
.sql-source-select .node-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sql-source[data-engine="postgres"] .sql-source-select { color: var(--blue); }
.sql-source[data-engine="clickhouse"] .sql-source-select { color: var(--orange); }
.sql-source[data-engine="sqlite"] .sql-source-select { color: var(--teal, var(--accent)); }
.sql-source-objects {
  min-width: 0;
  /* Keep room for the action buttons and the overlay scrollbar in narrow panels. */
  padding-inline: clamp(0px, 100% - 96px, var(--schema-indent)) 16px;
}

@container (width < 160px) {
  .repos-panel .repos-tree .tree-node.source-node.sql-source { padding-inline-start: 8px; }
  .sql-source :is(.tree-indent, .sql-source-kind, .sql-source-connected) { display: none; }
  .sql-source-objects { padding-inline-start: 8px; }
}

@container (width < 135px) {
  .sql-source-select .sql-engine-icon { display: none; }
}
</style>
