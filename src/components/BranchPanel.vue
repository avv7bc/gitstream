<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { useBranches } from "@/composables/useBranches";
import { useRemote, isRejectedNeedsFetch } from "@/composables/useRemote";
import { invoke, logError } from "@/composables/useProgress";
import { useRepo } from "@/composables/useRepo";
import { useLog } from "@/composables/useLog";
import { open } from "@tauri-apps/plugin-dialog";
import { showToast } from "@/composables/useToast";
import { highlight } from "@/utils/highlight";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import ConflictPreview from "@/components/ConflictPreview.vue";
import RenameBranchDialog from "@/components/dialogs/RenameBranchDialog.vue";
import StashSaveDialog from "@/components/dialogs/StashSaveDialog.vue";
import CreateBranchDialog from "@/components/dialogs/CreateBranchDialog.vue";
import RemoteDialog from "@/components/dialogs/RemoteDialog.vue";
import SetUpstreamDialog from "@/components/dialogs/SetUpstreamDialog.vue";
import RefIcon from "@/components/RefIcon.vue";
import WorktreeBadge from "@/components/WorktreeBadge.vue";
import type { BranchInfo, BranchWorktreeDeletion, TagInfo, StashEntry, StashPreviewMode, RemoteInfo, TagSyncState } from "@/types";
import { useI18n } from "@/composables/useI18n";
const { i18n } = useI18n();

function branchTooltip(branch: BranchInfo): string {
  const lines = [branch.name];
  if (branch.author) lines.push(`${i18n.value.branches.creator}: ${branch.author}`);
  return lines.join("\n");
}

const emit = defineEmits<{
  checkoutRemote: [remoteBranch: string];
  checkedOut: [];
  branchesChanged: [];
  tagsChanged: [];
  createTag: [];
  worktreeCreated: [path: string];
  worktreeRemoved: [path: string];
  stashPreview: [stash: StashEntry, mode: StashPreviewMode];
}>();
const { repoPath, repoInfo } = useRepo();

async function handleLocalDblClick(branch: BranchInfo) {
  if (branch.is_current) return;
  if (branch.worktree) {
    await openBranchWorktree(branch, false);
    return;
  }
  await checkout(branch.name);
  emit("checkedOut");
}

const {
  branches, tags, stashes, remotes, remoteUrls,
  checkout, createBranch, mergeBranch, rebaseOnto, renameBranch, deleteBranch, deleteRemoteBranch, pushBranch,
  deleteTag, pushTag, getTagSyncStatus,
  stashSave, stashApply, stashPop, stashDrop,
  addRemote, removeRemote, renameRemote, setRemoteUrl, setBranchUpstream,
} = useBranches();
const { fetchRemote, fetchAll, syncTags } = useRemote();

// Статус каждого тега относительно remote (заполняется по «Проверить теги»):
// имя → synced/diverged/local_only/remote_only. Пусто, пока не проверяли.
const tagSync = ref<Record<string, TagSyncState>>({});

async function refreshTagSync() {
  if (!remotes.value.length) return;
  try {
    const statuses = await getTagSyncStatus(remotes.value[0]);
    const map: Record<string, TagSyncState> = {};
    for (const s of statuses) map[s.name] = s.status;
    tagSync.value = map;
  } catch (e) {
    logError(String(e));
  }
}

const showSyncTagsConfirm = ref(false);

// Полная синхронизация тегов с remote (--force + --prune-tags), затем
// обновление списка и статусов.
async function handleSyncTags() {
  showSyncTagsConfirm.value = false;
  if (!remotes.value.length) return;
  const ok = await syncTags(remotes.value[0]);
  if (ok) {
    emit("tagsChanged");
    await refreshTagSync();
  }
}

function tagSyncLabel(name: string): string {
  const st = tagSync.value[name];
  if (st === "diverged") return "⇅";
  if (st === "local_only") return i18n.value.branches.tagLocalOnly;
  if (st === "remote_only") return i18n.value.branches.tagRemoteOnly;
  return "";
}

function tagSyncTitle(name: string): string {
  const st = tagSync.value[name];
  if (st === "diverged") return i18n.value.branches.tagDiverged;
  if (st === "local_only") return i18n.value.branches.tagLocalOnlyHint;
  if (st === "remote_only") return i18n.value.branches.tagRemoteOnlyHint;
  return "";
}

// --- Create branch ---
const showCreateBranchDialog = ref(false);
const createBranchStart = ref<string | null>(null);

function openCreateBranch(start: string | null) {
  createBranchStart.value = start;
  showCreateBranchDialog.value = true;
}

function handleCreateBranchCtx() {
  const b = ctxBranch.value;
  closeCtxMenu();
  openCreateBranch(b ? b.name : null);
}

function triggerCheckoutRemote() {
  const b = selectedRemoteBranches.value[0];
  if (!b) return;
  emit("checkoutRemote", b.name);
}

const integration = ref<{ branch: string; reference: string; mode: "merge" | "rebase" } | null>(null);
const integrationPending = ref(false);
const integrationBusy = ref(false);
const integrationOpen = computed(() => integration.value !== null);

function closeIntegration() {
  integration.value = null;
}

watch([repoPath, () => repoInfo.value?.current_branch], closeIntegration);

function openIntegration(branch: BranchInfo | null, mode: "merge" | "rebase") {
  if (!branch || branch.is_current || integrationBusy.value) return;
  const namespace = branch.is_remote ? "refs/remotes/" : "refs/heads/";
  integrationPending.value = true;
  integration.value = { branch: branch.name, reference: namespace + branch.name, mode };
}

function selectedIntegrationBranch() {
  const remote = selectedRemoteBranches.value[0];
  const local = selectedLocalBranches.value.find((b) => !b.is_current);
  return remote ?? local ?? null;
}

function triggerMerge() {
  openIntegration(selectedIntegrationBranch(), "merge");
}

function triggerRebase() {
  openIntegration(selectedIntegrationBranch(), "rebase");
}

defineExpose({ openCreateBranch, triggerCheckoutRemote, triggerMerge, triggerRebase, integrationOpen, closeIntegration, openLinkedBranch });

async function confirmCreateBranch(payload: {
  name: string;
  startPoint: string | null;
  checkout: boolean;
}) {
  showCreateBranchDialog.value = false;
  try {
    await createBranch(payload.name, payload.startPoint, payload.checkout);
    if (payload.checkout) emit("checkedOut");
    else emit("branchesChanged");
  } catch (e) {
    logError(`Create branch failed: ${e}`);
  }
}

// --- Context menu for local branches ---
const ctxMenu = ref<{ x: number; y: number } | null>(null);
const ctxBranch = ref<BranchInfo | null>(null);

function onBranchContextMenu(e: MouseEvent, branch: BranchInfo) {
  e.preventDefault();
  e.stopPropagation();
  // Right-clicking an unselected branch selects just that branch first.
  const key = `local:${branch.name}`;
  if (!selectedKeys.value.has(key)) {
    selectedKeys.value = new Set([key]);
    anchorKey.value = key;
  }
  ctxMenu.value = { x: e.clientX, y: e.clientY };
  ctxBranch.value = branch;
}

function closeCtxMenu() {
  ctxMenu.value = null;
  ctxBranch.value = null;
}

function resolveRemoteFor(branch: BranchInfo): string {
  if (branch.upstream) {
    const idx = branch.upstream.indexOf("/");
    if (idx > 0) return branch.upstream.slice(0, idx);
  }
  return remotes.value[0] ?? "origin";
}

// --- Actions ---
const showRenameDialog = ref(false);
const targetBranch = ref<BranchInfo | null>(null);
type BranchDeleteTarget = { name: string; worktree: BranchWorktreeDeletion | null };
type BranchDeletePlan = { repo: string; targets: BranchDeleteTarget[] };
const deletePlan = ref<BranchDeletePlan | null>(null);
const forceDeletePlan = ref<BranchDeletePlan | null>(null);
const deleteBusy = ref(false);
const worktreeDeleteErrors = ref<string[]>([]);
const worktreeTargets = computed(() => deletePlan.value?.targets.filter((target) => target.worktree) ?? []);

watch(repoPath, () => {
  deletePlan.value = null;
  forceDeletePlan.value = null;
  worktreeDeleteErrors.value = [];
});

const openingWorktree = ref(false);
async function handleOpenWorktreeCtx() {
  const branch = ctxBranch.value;
  closeCtxMenu();
  if (branch) await openBranchWorktree(branch, true);
}

async function openLinkedBranch(name: string) {
  const branch = branches.value.find((candidate) => !candidate.is_remote && candidate.name === name);
  if (branch?.worktree && branch.worktree.dirty !== null) await openBranchWorktree(branch, false);
}

async function openBranchWorktree(branch: BranchInfo, allowCreate: boolean) {
  const path = repoPath.value;
  if (!path || branch.is_current || openingWorktree.value) return;
  openingWorktree.value = true;
  try {
    const args = { repoPath: path, branch: branch.name };
    let worktree = await invoke<string | null>("do_open_worktree", args);
    if (allowCreate && !worktree && repoPath.value === path) {
      const destination = await open({
        directory: true,
        multiple: false,
        title: i18n.value.branches.worktreeFolder,
      });
      if (!destination || repoPath.value !== path) return;
      worktree = await invoke<string | null>("do_open_worktree", { ...args, destination });
    }
    if (worktree && repoPath.value === path) emit("worktreeCreated", worktree);
  } catch (error) {
    logError(String(error));
  } finally {
    openingWorktree.value = false;
  }
}

async function handleCheckoutCtx() {
  const b = ctxBranch.value;
  closeCtxMenu();
  if (!b || b.is_current) return;
  try {
    await handleLocalDblClick(b);
  } catch (e) {
    logError(`Checkout failed: ${e}`);
  }
}

function handleMergeCtx() {
  const branch = ctxBranch.value;
  closeCtxMenu();
  openIntegration(branch, "merge");
}

async function confirmIntegration() {
  const current = integration.value;
  const path = repoPath.value;
  if (!current || !path || integrationPending.value || integrationBusy.value) return;
  closeIntegration();
  integrationBusy.value = true;
  try {
    if (current.mode === "merge") await mergeBranch(current.reference);
    else await rebaseOnto(current.reference);
  } catch (e) {
    logError(String(e));
  } finally {
    integrationBusy.value = false;
    if (repoPath.value === path) emit("branchesChanged");
  }
}

async function handlePushCtx() {
  const b = ctxBranch.value;
  closeCtxMenu();
  if (!b) return;
  try {
    await pushBranch(b.name, resolveRemoteFor(b), false);
    emit("branchesChanged");
  } catch (e) {
    logError(`Push failed: ${e}`);
    // Автоматический fetch: подтягиваем удалённые коммиты, чтобы причина
    // отказа была видна в графе и behind-счётчике.
    if (isRejectedNeedsFetch(e)) {
      await fetchRemote(resolveRemoteFor(b));
      emit("branchesChanged");
    }
  }
}

function handleRebaseCtx() {
  const branch = ctxBranch.value;
  closeCtxMenu();
  openIntegration(branch, "rebase");
}

function handleRenameCtx() {
  targetBranch.value = ctxBranch.value;
  closeCtxMenu();
  showRenameDialog.value = true;
}

async function confirmRename(newName: string) {
  const b = targetBranch.value;
  showRenameDialog.value = false;
  if (!b) return;
  try {
    await renameBranch(b.name, newName);
    emit("branchesChanged");
  } catch (e) {
    logError(`Rename failed: ${e}`);
  }
  targetBranch.value = null;
}

async function handleDeleteCtx() {
  const repo = repoPath.value;
  const branches = deletableBranches.value.map((branch) => branch.name);
  closeCtxMenu();
  if (!repo || !branches.length || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    const targets = await Promise.all(branches.map(async (name) => ({
      name,
      worktree: await invoke<BranchWorktreeDeletion | null>("get_branch_worktree_deletion", {
        repoPath: repo, branch: name,
      }),
    })));
    if (repoPath.value === repo) deletePlan.value = { repo, targets };
  } catch (error) {
    logError(String(error));
    if (repoPath.value === repo) worktreeDeleteErrors.value = [String(error)];
  } finally {
    deleteBusy.value = false;
  }
}

async function executeBranchDeletion(plan: BranchDeletePlan, force: boolean) {
  if (repoPath.value !== plan.repo || deleteBusy.value) return;
  deleteBusy.value = true;
  deletePlan.value = null;
  forceDeletePlan.value = null;
  const errors: string[] = [];
  const worktreeErrors: string[] = [];
  const notMerged: BranchDeleteTarget[] = [];
  try {
    for (const target of plan.targets) {
      try {
        await deleteBranch(plan.repo, target.name, force, target.worktree);
        if (target.worktree) emit("worktreeRemoved", target.worktree.path);
      } catch (error) {
        const detail = `${target.name}: ${error}`;
        if (target.worktree) worktreeErrors.push(detail);
        else if (!force && String(error).includes("not fully merged")) notMerged.push(target);
        else errors.push(detail);
      }
    }
  } finally {
    deleteBusy.value = false;
  }
  const failures = [...errors, ...worktreeErrors];
  if (failures.length) logError(`Delete failed:\n${failures.join("\n")}`);
  if (repoPath.value !== plan.repo) return;
  emit("branchesChanged");
  worktreeDeleteErrors.value = worktreeErrors;
  if (notMerged.length) forceDeletePlan.value = { repo: plan.repo, targets: notMerged };
  else clearSelection();
}

// --- Tag context menu ---
const tagCtxMenu = ref<{ x: number; y: number } | null>(null);
const ctxTag = ref<TagInfo | null>(null);
const showDeleteTagConfirm = ref(false);
const targetTags = ref<TagInfo[]>([]);
const showForcePushTagConfirm = ref(false);
const forcePushTagTargets = ref<TagInfo[]>([]);

function onTagContextMenu(e: MouseEvent, tag: TagInfo) {
  e.preventDefault();
  e.stopPropagation();
  // Right-clicking an unselected tag selects just that tag first.
  const key = `tag:${tag.name}`;
  if (!selectedKeys.value.has(key)) {
    selectedKeys.value = new Set([key]);
    anchorKey.value = key;
  }
  tagCtxMenu.value = { x: e.clientX, y: e.clientY };
  ctxTag.value = tag;
}

function closeTagCtxMenu() {
  tagCtxMenu.value = null;
  ctxTag.value = null;
}

const hasRemote = computed(() => remotes.value.length > 0);

// Отказ push'а тега из-за того, что на remote уже есть тег с этим именем
// (но другим коммитом). Лечится force-push'ем.
function isTagClobber(e: unknown): boolean {
  return /already exists|would clobber|non-fast-forward|\[rejected\]/i.test(String(e));
}

async function pushTags(targets: TagInfo[], remote: string, force: boolean) {
  const errors: string[] = [];
  const needForce: TagInfo[] = [];
  for (const t of targets) {
    try {
      await pushTag(remote, t.name, false, force);
    } catch (e) {
      if (!force && isTagClobber(e)) needForce.push(t);
      else errors.push(`${t.name}: ${e}`);
    }
  }
  if (errors.length) logError(`Push tag failed:\n${errors.join("\n")}`);
  emit("tagsChanged");
  return needForce;
}

async function handlePushTagCtx() {
  const targets = selectedTags.value;
  closeTagCtxMenu();
  if (!targets.length) return;
  const remote = remotes.value[0] ?? "origin";
  // Обычный push; теги, отклонённые из-за расхождения, предлагаем force-push'нуть.
  const needForce = await pushTags(targets, remote, false);
  if (needForce.length) {
    forcePushTagTargets.value = needForce;
    showForcePushTagConfirm.value = true;
  }
}

async function confirmForcePushTag() {
  const targets = forcePushTagTargets.value;
  showForcePushTagConfirm.value = false;
  forcePushTagTargets.value = [];
  if (!targets.length) return;
  const remote = remotes.value[0] ?? "origin";
  await pushTags(targets, remote, true);
  await refreshTagSync();
}

function handleDeleteTagCtx() {
  targetTags.value = [...selectedTags.value];
  closeTagCtxMenu();
  if (!targetTags.value.length) return;
  showDeleteTagConfirm.value = true;
}

async function confirmDeleteTag(alsoRemote: boolean) {
  const targets = targetTags.value;
  showDeleteTagConfirm.value = false;
  if (!targets.length) return;
  const errors: string[] = [];
  for (const t of targets) {
    try {
      await deleteTag(t.name);
      if (alsoRemote && remotes.value.length > 0) {
        await pushTag(remotes.value[0], t.name, true);
      }
    } catch (e) {
      errors.push(`${t.name}: ${e}`);
    }
  }
  if (errors.length) logError(`Delete tag failed:\n${errors.join("\n")}`);
  clearSelection();
  emit("tagsChanged");
  targetTags.value = [];
}

// --- Remotes (управление: add/edit-url/rename/remove + fetch) ---
const remoteMgmtCtxMenu = ref<{ x: number; y: number } | null>(null);
const ctxRemote = ref<RemoteInfo | null>(null);
const showRemoteDialog = ref(false);
const remoteDialogMode = ref<"add" | "editUrl" | "rename">("add");
const remoteDialogTarget = ref<RemoteInfo | null>(null);
const showRemoveRemoteConfirm = ref(false);

function onRemoteMgmtContextMenu(e: MouseEvent, remote: RemoteInfo) {
  e.preventDefault();
  e.stopPropagation();
  remoteMgmtCtxMenu.value = { x: e.clientX, y: e.clientY };
  ctxRemote.value = remote;
}

function closeRemoteMgmtCtxMenu() {
  remoteMgmtCtxMenu.value = null;
  ctxRemote.value = null;
}

function openAddRemote() {
  remoteDialogMode.value = "add";
  remoteDialogTarget.value = null;
  showRemoteDialog.value = true;
}

function openEditRemoteUrl() {
  remoteDialogTarget.value = ctxRemote.value;
  remoteDialogMode.value = "editUrl";
  closeRemoteMgmtCtxMenu();
  showRemoteDialog.value = true;
}

function openRenameRemote() {
  remoteDialogTarget.value = ctxRemote.value;
  remoteDialogMode.value = "rename";
  closeRemoteMgmtCtxMenu();
  showRemoteDialog.value = true;
}

async function confirmRemoteDialog(name: string, url: string) {
  const mode = remoteDialogMode.value;
  const target = remoteDialogTarget.value;
  showRemoteDialog.value = false;
  try {
    if (mode === "add") await addRemote(name, url);
    else if (mode === "editUrl" && target) await setRemoteUrl(target.name, url);
    else if (mode === "rename" && target) await renameRemote(target.name, name);
    emit("branchesChanged");
  } catch (e) {
    logError(`Remote operation failed: ${e}`);
  }
  remoteDialogTarget.value = null;
}

function handleRemoveRemoteCtx() {
  remoteDialogTarget.value = ctxRemote.value;
  closeRemoteMgmtCtxMenu();
  if (!remoteDialogTarget.value) return;
  showRemoveRemoteConfirm.value = true;
}

async function confirmRemoveRemote() {
  const target = remoteDialogTarget.value;
  showRemoveRemoteConfirm.value = false;
  if (!target) return;
  try {
    await removeRemote(target.name);
    emit("branchesChanged");
  } catch (e) {
    logError(`Remove remote failed: ${e}`);
  }
  remoteDialogTarget.value = null;
}

async function handleFetchRemoteCtx(prune: boolean) {
  const r = ctxRemote.value;
  closeRemoteMgmtCtxMenu();
  if (!r) return;
  await fetchRemote(r.name, prune);
  emit("branchesChanged");
}

async function handleFetchAllCtx() {
  await fetchAll(false);
  emit("branchesChanged");
}

// --- Set upstream for a local branch ---
const showSetUpstreamDialog = ref(false);
const upstreamBranch = ref<BranchInfo | null>(null);

function handleSetUpstreamCtx() {
  upstreamBranch.value = ctxBranch.value;
  closeCtxMenu();
  if (!upstreamBranch.value) return;
  showSetUpstreamDialog.value = true;
}

async function confirmSetUpstream(upstream: string | null) {
  const b = upstreamBranch.value;
  showSetUpstreamDialog.value = false;
  if (!b) return;
  try {
    await setBranchUpstream(b.name, upstream);
    emit("branchesChanged");
  } catch (e) {
    logError(`Set upstream failed: ${e}`);
  }
  upstreamBranch.value = null;
}

// Имена remote-веток для выбора upstream (origin/main, ...).
const remoteBranchNames = computed(() => remoteBranches.value.map((b) => b.name));

const filteredRemotes = computed(() => {
  if (!q.value) return remoteUrls.value;
  return remoteUrls.value.filter(
    (r) => r.name.toLowerCase().includes(q.value) || r.url.toLowerCase().includes(q.value),
  );
});

// --- Remote branch context menu ---
const remoteCtxMenu = ref<{ x: number; y: number } | null>(null);
const remoteCtxBranch = ref<BranchInfo | null>(null);
const showDeleteRemoteConfirm = ref(false);
const targetRemoteBranches = ref<BranchInfo[]>([]);

const selectedRemoteBranches = computed(() =>
  remoteBranches.value.filter((b) => selectedKeys.value.has(`remote:${b.name}`)),
);

function parseRemoteBranch(fullName: string): { remote: string; branch: string } {
  const idx = fullName.indexOf("/");
  return idx > 0
    ? { remote: fullName.slice(0, idx), branch: fullName.slice(idx + 1) }
    : { remote: fullName, branch: fullName };
}

function onRemoteBranchContextMenu(e: MouseEvent, branch: BranchInfo) {
  e.preventDefault();
  e.stopPropagation();
  const key = `remote:${branch.name}`;
  if (!selectedKeys.value.has(key)) {
    selectedKeys.value = new Set([key]);
    anchorKey.value = key;
  }
  remoteCtxMenu.value = { x: e.clientX, y: e.clientY };
  remoteCtxBranch.value = branch;
}

function closeRemoteCtxMenu() {
  remoteCtxMenu.value = null;
  remoteCtxBranch.value = null;
}

function handleCheckoutRemoteCtx() {
  const b = remoteCtxBranch.value;
  closeRemoteCtxMenu();
  if (!b) return;
  emit("checkoutRemote", b.name);
}

function handleMergeRemoteCtx() {
  const branch = remoteCtxBranch.value;
  closeRemoteCtxMenu();
  openIntegration(branch, "merge");
}

function handleRebaseRemoteCtx() {
  const branch = remoteCtxBranch.value;
  closeRemoteCtxMenu();
  openIntegration(branch, "rebase");
}

function handleDeleteRemoteCtx() {
  targetRemoteBranches.value = [...selectedRemoteBranches.value];
  closeRemoteCtxMenu();
  if (!targetRemoteBranches.value.length) return;
  showDeleteRemoteConfirm.value = true;
}

async function confirmDeleteRemote() {
  const targets = targetRemoteBranches.value;
  showDeleteRemoteConfirm.value = false;
  if (!targets.length) return;
  const errors: string[] = [];
  for (const b of targets) {
    const { remote, branch } = parseRemoteBranch(b.name);
    try {
      await deleteRemoteBranch(remote, branch);
    } catch (e) {
      errors.push(`${b.name}: ${e}`);
    }
  }
  if (errors.length) logError(`Delete remote branch failed:\n${errors.join("\n")}`);
  clearSelection();
  emit("branchesChanged");
  targetRemoteBranches.value = [];
}

// --- Stash context menu ---
const { selectedCommit } = useLog();
const canCompareStashWithCommit = computed(() => !!selectedCommit.value && selectedCommit.value !== "__worktree__");

function openStashPreview(stash: StashEntry | null, mode: StashPreviewMode = "saved") {
  closeStashCtxMenu();
  if (stash) emit("stashPreview", stash, mode);
}

const stashCtxMenu = ref<{ x: number; y: number } | null>(null);
const ctxStash = ref<StashEntry | null>(null);
const showStashSaveDialog = ref(false);
const showDropStashConfirm = ref(false);
const targetStash = ref<StashEntry | null>(null);

function onStashContextMenu(e: MouseEvent, stash: StashEntry) {
  e.preventDefault();
  e.stopPropagation();
  stashCtxMenu.value = { x: e.clientX, y: e.clientY };
  ctxStash.value = stash;
}

function closeStashCtxMenu() {
  stashCtxMenu.value = null;
  ctxStash.value = null;
}

async function handleStashApplyCtx() {
  const s = ctxStash.value;
  closeStashCtxMenu();
  if (!s) return;
  try {
    await stashApply(s.index);
    emit("branchesChanged");
  } catch (e) {
    logError(`Apply stash failed: ${e}`);
  }
}

async function handleStashPopCtx() {
  const s = ctxStash.value;
  closeStashCtxMenu();
  if (!s) return;
  try {
    await stashPop(s.index);
    emit("branchesChanged");
  } catch (e) {
    logError(`Pop stash failed: ${e}`);
  }
}

async function handlePopWithIndex() {
  const stash = ctxStash.value;
  const path = repoPath.value;
  closeStashCtxMenu();
  if (!stash || !path) return;
  try {
    const stashRemoved = await invoke<boolean>("do_pop_stash_with_index", {
      repoPath: path,
      index: stash.index,
      expected: stash.oid,
    });
    if (!stashRemoved && repoPath.value === path) {
      showToast({ title: i18n.value.toolbar.stash, text: i18n.value.branches.stashRestoredAndKept });
    }
  } catch (error) {
    logError(String(error));
  } finally {
    if (repoPath.value === path) emit("branchesChanged");
  }
}

function handleStashDropCtx() {
  targetStash.value = ctxStash.value;
  closeStashCtxMenu();
  showDropStashConfirm.value = true;
}

async function confirmDropStash() {
  const s = targetStash.value;
  showDropStashConfirm.value = false;
  if (!s) {
    targetStash.value = null;
    return;
  }
  try {
    await stashDrop(s.index);
    emit("branchesChanged");
  } catch (e) {
    logError(`Drop stash failed: ${e}`);
  }
  targetStash.value = null;
}

async function confirmStashSave(payload: {
  message: string | null;
  includeUntracked: boolean;
}) {
  showStashSaveDialog.value = false;
  try {
    await stashSave(payload.message, payload.includeUntracked);
    emit("branchesChanged");
  } catch (e) {
    logError(`Stash failed: ${e}`);
  }
}

const filter = ref("");
const expandedSections = ref({
  local: true,
  worktrees: true,
  remote: true,
  remotes: false,
  tags: false,
  stashes: false,
});

const q = computed(() => filter.value.toLowerCase());

const localBranches = computed(() => {
  const list = branches.value.filter((b) => !b.is_remote);
  if (!q.value) return list;
  return list.filter((b) =>
    b.name.toLowerCase().includes(q.value) ||
    (b.upstream && b.upstream.toLowerCase().includes(q.value))
  );
});
const worktreeBranches = computed(() => branches.value.filter((branch) => branch.worktree
  && (!q.value || branch.name.toLowerCase().includes(q.value) || branch.worktree.path.toLowerCase().includes(q.value))
));

function worktreeState(branch: BranchInfo) {
  const t = i18n.value.branches;
  if (branch.worktree?.dirty === true) return t.worktreeStateDirty;
  if (branch.worktree?.dirty === false) return t.worktreeStateClean;
  return t.worktreeStateUnknown;
}

const remoteBranches = computed(() => {
  const list = branches.value.filter((b) => b.is_remote);
  if (!q.value) return list;
  return list.filter((b) => b.name.toLowerCase().includes(q.value));
});
const filteredTags = computed(() => {
  if (!q.value) return tags.value;
  return tags.value.filter((t) =>
    t.name.toLowerCase().includes(q.value) ||
    t.oid.toLowerCase().includes(q.value) ||
    (t.message && t.message.toLowerCase().includes(q.value))
  );
});
const filteredStashes = computed(() => {
  if (!q.value) return stashes.value;
  return stashes.value.filter((s) =>
    s.message.toLowerCase().includes(q.value) ||
    s.date.toLowerCase().includes(q.value)
  );
});

function toggleSection(key: keyof typeof expandedSections.value) {
  expandedSections.value[key] = !expandedSections.value[key];
}

// --- Item selection (single + multi via shift / ctrl) ---
const selectedKeys = ref<Set<string>>(new Set());
const anchorKey = ref<string | null>(null);

function sectionOf(key: string): string {
  return key.slice(0, key.indexOf(":"));
}

// Ordered item keys for the section a given key belongs to.
function sectionKeys(section: string): string[] {
  switch (section) {
    case "local":
      return localBranches.value.map((b) => `local:${b.name}`);
    case "remote":
      return remoteBranches.value.map((b) => `remote:${b.name}`);
    case "tag":
      return filteredTags.value.map((t) => `tag:${t.name}`);
    case "stash":
      return filteredStashes.value.map((s) => `stash:${s.index}`);
    default:
      return [];
  }
}

function selectItem(key: string, event: MouseEvent) {
  // Only the primary (left) button changes selection. A right-button
  // mousedown fires before `contextmenu`; if it ran the plain-click path
  // it would collapse a multi-selection before the context menu opens.
  if (event.button !== 0) return;
  // Shift+click: range from the anchor, but only within one section.
  if (
    event.shiftKey &&
    anchorKey.value &&
    sectionOf(anchorKey.value) === sectionOf(key)
  ) {
    const keys = sectionKeys(sectionOf(key));
    const from = keys.indexOf(anchorKey.value);
    const to = keys.indexOf(key);
    if (from !== -1 && to !== -1) {
      const [lo, hi] = from <= to ? [from, to] : [to, from];
      selectedKeys.value = new Set(keys.slice(lo, hi + 1));
      return;
    }
  }
  // Ctrl/Cmd+click: toggle a single key, move the anchor.
  if (event.ctrlKey || event.metaKey) {
    const next = new Set(selectedKeys.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selectedKeys.value = next;
    anchorKey.value = key;
    return;
  }
  // Plain click: replace selection.
  selectedKeys.value = new Set([key]);
  anchorKey.value = key;
}

function clearSelection() {
  selectedKeys.value = new Set();
  anchorKey.value = null;
}

// Tags currently selected, in display order.
const selectedTags = computed(() =>
  filteredTags.value.filter((t) => selectedKeys.value.has(`tag:${t.name}`)),
);

// Local branches currently selected, in display order.
const selectedLocalBranches = computed(() =>
  localBranches.value.filter((b) => selectedKeys.value.has(`local:${b.name}`)),
);
// Selected local branches eligible for deletion — the current branch can't be deleted.
const deletableBranches = computed(() =>
  selectedLocalBranches.value.filter((b) => !b.is_current),
);
const multiBranch = computed(() => selectedLocalBranches.value.length > 1);

// --- Имя remote-ветки: префикс remote («origin/») и короткое имя ---
// Префикс — самое длинное известное имя remote (имена remote могут
// содержать «/»); если не нашлось — всё до первого «/».
function splitRemoteName(fullName: string): { prefix: string; short: string } {
  let remote = "";
  for (const r of remotes.value) {
    if (fullName.startsWith(`${r}/`) && r.length > remote.length) remote = r;
  }
  if (!remote) remote = parseRemoteBranch(fullName).remote;
  const cut = fullName.startsWith(`${remote}/`) ? remote.length + 1 : 0;
  return { prefix: fullName.slice(0, cut), short: fullName.slice(cut) };
}

// Подсветка совпадений фильтра в куске [start, end) строки: совпадения ищутся
// по всей строке, поэтому найденное на стыке префикса и имени подсвечивается
// в обоих кусках так же, как раньше в цельном имени.
function highlightSlice(text: string, query: string, start: number, end: number): string {
  const q = query.trim();
  const part = text.slice(start, end);
  if (!q) return highlight(part, "");
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  let html = "";
  let pos = start;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    const a = Math.max(at, start);
    const b = Math.min(at + m[0].length, end);
    if (b <= a) continue;
    html += highlight(text.slice(pos, a), "");
    html += `<mark class="hl">${highlight(text.slice(a, b), "")}</mark>`;
    pos = b;
  }
  return html + highlight(text.slice(pos, end), "");
}

function remotePrefixHtml(fullName: string): string {
  const { prefix } = splitRemoteName(fullName);
  return highlightSlice(fullName, filter.value, 0, prefix.length);
}

function remoteShortHtml(fullName: string): string {
  const { prefix } = splitRemoteName(fullName);
  return highlightSlice(fullName, filter.value, prefix.length, fullName.length);
}

// --- Шапки контекстных меню (.ctx-header, опциональный хук скина) ---
function selectedCountLabel(n: number): string {
  return i18n.value.sidebar.selectedCount.replace("{n}", String(n));
}
const branchCtxHeader = computed(() =>
  multiBranch.value ? selectedCountLabel(selectedLocalBranches.value.length) : ctxBranch.value?.name ?? "",
);
const remoteCtxHeader = computed(() =>
  selectedRemoteBranches.value.length > 1
    ? selectedCountLabel(selectedRemoteBranches.value.length)
    : remoteCtxBranch.value?.name ?? "",
);
const tagCtxHeader = computed(() => {
  if (selectedTags.value.length > 1) return selectedCountLabel(selectedTags.value.length);
  const t = ctxTag.value;
  return t ? `${t.name} → ${t.oid.slice(0, 7)}` : "";
});
const stashCtxHeader = computed(() => (ctxStash.value ? `stash@{${ctxStash.value.index}}` : ""));
</script>

<template>
  <div class="branch-panel" @contextmenu.prevent>
    <div class="panel-title-bar">
      <span class="panel-title">{{ i18n.branches.title }}</span>
      <input
        v-model="filter"
        type="text"
        :placeholder="i18n.branches.filter"
        class="filter-input"
      />
    </div>

    <div class="sections" @selectstart.prevent>
      <!-- Local Branches -->
      <div class="section">
        <div class="section-header" @click="toggleSection('local')">
          <svg
            class="chevron"
            :class="{ expanded: expandedSections.local }"
            width="12" height="12" viewBox="0 0 12 12"
          >
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <span class="section-title">{{ i18n.branches.localBranches }}</span>
          <span class="section-count">{{ localBranches.length }}</span>
          <button
            class="section-action"
            :title="i18n.branches.createBranch"
            @click.stop="openCreateBranch(null)"
          >+</button>
        </div>
        <div v-if="expandedSections.local" class="section-items">
          <div
            v-for="branch in localBranches"
            :key="branch.name"
            class="branch-item"
            :class="{ current: branch.is_current, selected: selectedKeys.has(`local:${branch.name}`) }"
            v-tooltip="branchTooltip(branch)"
            @mousedown="selectItem(`local:${branch.name}`, $event)"
            @dblclick="handleLocalDblClick(branch)"
            @contextmenu="onBranchContextMenu($event, branch)"
          >
            <WorktreeBadge v-if="branch.worktree && !branch.is_current" :worktree="branch.worktree" />
            <RefIcon v-else kind="local-branch" class="bp-icon bp-icon--branch" />
            <span class="branch-arrow">›</span>
            <span class="branch-name" v-html="highlight(branch.name, filter)" />
            <span v-if="branch.ahead > 0" class="ahead-badge" :title="`${branch.ahead} ahead`">
              {{ branch.ahead }}
            </span>
            <span v-if="branch.behind > 0" class="behind-badge" :title="`${branch.behind} behind`">
              {{ branch.behind }}
            </span>
            <span
              v-if="!branch.upstream"
              class="no-upstream-label"
              :title="i18n.sidebar.localOnlyTitle"
            >{{ i18n.sidebar.localOnly }}</span>
          </div>
        </div>
      </div>

      <div v-if="worktreeBranches.length" class="section worktrees-section">
        <button type="button" class="section-header worktrees-header" :aria-expanded="expandedSections.worktrees"
          @click="toggleSection('worktrees')">
          <svg class="chevron" :class="{ expanded: expandedSections.worktrees }" width="12" height="12"
            viewBox="0 0 12 12" aria-hidden="true">
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" />
          </svg>
          <span class="section-title">{{ i18n.branches.worktrees }}</span>
          <span class="section-count">{{ worktreeBranches.length }}</span>
        </button>
        <div v-if="expandedSections.worktrees" class="section-items">
          <button v-for="branch in worktreeBranches" :key="branch.name" type="button" class="branch-item worktree-row"
            :aria-current="branch.is_current ? 'true' : undefined"
            :disabled="branch.is_current || branch.worktree?.dirty === null || openingWorktree"
            :title="branch.worktree?.path" @click="openBranchWorktree(branch, false)">
            <WorktreeBadge :worktree="branch.worktree" />
            <span class="worktree-row-label">
              <span class="branch-name">{{ branch.name }}</span>
              <span class="worktree-row-path">{{ branch.worktree?.path }}</span>
            </span>
            <span class="worktree-row-state" :class="{ dirty: branch.worktree?.dirty === true }">
              {{ worktreeState(branch) }}
            </span>
          </button>
        </div>
      </div>

      <!-- Remote Branches -->
      <div class="section">
        <div class="section-header" @click="toggleSection('remote')">
          <svg
            class="chevron"
            :class="{ expanded: expandedSections.remote }"
            width="12" height="12" viewBox="0 0 12 12"
          >
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <span class="section-title">{{ i18n.branches.remoteBranches }}</span>
          <span class="section-count">{{ remoteBranches.length }}</span>
        </div>
        <div v-if="expandedSections.remote && remoteBranches.length" class="section-items">
          <div
            v-for="branch in remoteBranches"
            :key="branch.name"
            class="branch-item"
            :class="{ selected: selectedKeys.has(`remote:${branch.name}`) }"
            v-tooltip="branchTooltip(branch)"
            @mousedown="selectItem(`remote:${branch.name}`, $event)"
            @dblclick="emit('checkoutRemote', branch.name)"
            @contextmenu="onRemoteBranchContextMenu($event, branch)"
          >
            <RefIcon kind="remote-branch" class="bp-icon bp-icon--remote" />
            <span class="branch-name"><span class="remote-prefix" v-html="remotePrefixHtml(branch.name)" /><span class="branch-short" v-html="remoteShortHtml(branch.name)" /></span>
          </div>
        </div>
      </div>

      <!-- Remotes (управление) -->
      <div class="section">
        <div class="section-header" @click="toggleSection('remotes')">
          <svg
            class="chevron"
            :class="{ expanded: expandedSections.remotes }"
            width="12" height="12" viewBox="0 0 12 12"
          >
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <span class="section-title">{{ i18n.branches.remotes }}</span>
          <span class="section-count">{{ filteredRemotes.length }}</span>
          <button
            v-if="filteredRemotes.length"
            class="section-add-btn section-fetch-btn"
            :title="i18n.toolbar.fetchAll"
            @click.stop="handleFetchAllCtx"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <path d="M13 8a5 5 0 1 1-1.46-3.54"/>
              <path d="M13 2.5V5h-2.5"/>
            </svg>
          </button>
          <button
            class="section-add-btn"
            :title="i18n.branches.addRemote"
            @click.stop="openAddRemote"
          >+</button>
        </div>
        <div v-if="expandedSections.remotes && filteredRemotes.length" class="section-items">
          <div
            v-for="remote in filteredRemotes"
            :key="remote.name"
            class="branch-item remote-mgmt-item"
            v-tooltip="`${remote.name}\n${remote.url}`"
            @contextmenu="onRemoteMgmtContextMenu($event, remote)"
          >
            <RefIcon kind="remote-branch" class="bp-icon bp-icon--remote-mgmt" />
            <span class="branch-name" v-html="highlight(remote.name, filter)" />
            <span class="remote-url">{{ remote.url }}</span>
          </div>
        </div>
      </div>

      <!-- Tags -->
      <div class="section">
        <div class="section-header" @click="toggleSection('tags')">
          <svg
            class="chevron"
            :class="{ expanded: expandedSections.tags }"
            width="12" height="12" viewBox="0 0 12 12"
          >
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <span class="section-title">{{ i18n.branches.tags }}</span>
          <span class="section-count">{{ filteredTags.length }}</span>
          <button
            v-if="hasRemote"
            class="section-add-btn"
            :title="i18n.branches.checkRemoteTags"
            @click.stop="refreshTagSync"
          >⟲</button>
          <button
            v-if="hasRemote"
            class="section-add-btn"
            :title="i18n.branches.syncTags"
            @click.stop="showSyncTagsConfirm = true"
          >⇅</button>
          <button
            class="section-add-btn"
            :title="i18n.branches.addTag"
            @click.stop="emit('createTag')"
          >+</button>
        </div>
        <div v-if="expandedSections.tags && filteredTags.length" class="section-items">
          <div
            v-for="tag in filteredTags"
            :key="tag.name"
            class="branch-item"
            :class="{ selected: selectedKeys.has(`tag:${tag.name}`) }"
            @mousedown="selectItem(`tag:${tag.name}`, $event)"
            @contextmenu="onTagContextMenu($event, tag)"
          >
            <RefIcon kind="tag" class="bp-icon bp-icon--tag" />
            <span class="branch-name" v-html="highlight(tag.name, filter)" />
            <span
              v-if="tagSync[tag.name] && tagSync[tag.name] !== 'synced'"
              class="tag-sync-badge"
              :class="`tag-sync--${tagSync[tag.name]}`"
              :title="tagSyncTitle(tag.name)"
            >{{ tagSyncLabel(tag.name) }}</span>
          </div>
        </div>
      </div>

      <!-- Stashes -->
      <div class="section">
        <div class="section-header" @click="toggleSection('stashes')">
          <svg
            class="chevron"
            :class="{ expanded: expandedSections.stashes }"
            width="12" height="12" viewBox="0 0 12 12"
          >
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <span class="section-title">{{ i18n.branches.stashes }}</span>
          <span class="section-count">{{ filteredStashes.length }}</span>
          <button
            class="section-action"
            :title="i18n.branches.stashChanges"
            @click.stop="showStashSaveDialog = true"
          >+</button>
        </div>
        <div v-if="expandedSections.stashes && filteredStashes.length" class="section-items">
          <div
            v-for="stash in filteredStashes"
            :key="stash.index"
            class="branch-item stash-item"
            :class="{ selected: selectedKeys.has(`stash:${stash.index}`) }"
            @mousedown="selectItem(`stash:${stash.index}`, $event)"
            @click.exact="openStashPreview(stash)"
            @contextmenu="onStashContextMenu($event, stash)"
          >
            <RefIcon kind="stash" class="bp-icon bp-icon--stash" />
            <div class="stash-info">
              <span class="branch-name" v-html="highlight(stash.message, filter)" />
              <span class="stash-date" v-html="highlight(stash.date, filter)" />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Context menu for local branches -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        class="ctx-menu"
        :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="branchCtxHeader" class="ctx-header ctx-header--name">{{ branchCtxHeader }}</div>
        <button
          class="ctx-item"
          :disabled="ctxBranch?.is_current || multiBranch"
          @click="handleCheckoutCtx"
        >{{ i18n.branches.checkout }}</button>
        <button
          class="ctx-item"
          :disabled="ctxBranch?.is_current || multiBranch || openingWorktree"
          @click="handleOpenWorktreeCtx"
        >{{ i18n.branches.openWorktree }}</button>
        <div class="ctx-separator" />
        <button
          class="ctx-item"
          :disabled="ctxBranch?.is_current || multiBranch"
          @click="handleMergeCtx"
        >{{ i18n.branches.merge }}</button>
        <button
          class="ctx-item"
          :disabled="ctxBranch?.is_current || multiBranch"
          @click="handleRebaseCtx"
        >{{ i18n.branches.rebaseOnto }}</button>
        <button
          class="ctx-item"
          :disabled="multiBranch"
          @click="handlePushCtx"
        >{{ i18n.branches.push }}</button>
        <div class="ctx-separator" />
        <button
          class="ctx-item"
          :disabled="multiBranch"
          @click="handleCreateBranchCtx"
        >{{ i18n.branches.createFrom }}</button>
        <button
          class="ctx-item"
          :disabled="multiBranch"
          @click="handleRenameCtx"
        >{{ i18n.branches.rename }}</button>
        <button
          class="ctx-item"
          :disabled="multiBranch || !hasRemote"
          @click="handleSetUpstreamCtx"
        >{{ i18n.branches.setUpstream }}</button>
        <button
          class="ctx-item ctx-danger"
          :disabled="!deletableBranches.length"
          @click="handleDeleteCtx"
        >{{ deletableBranches.length > 1 ? `Delete ${deletableBranches.length} Branches` : i18n.branches.delete }}</button>
      </div>
      <div
        v-if="ctxMenu"
        class="ctx-backdrop"
        @click="closeCtxMenu"
        @contextmenu.prevent="closeCtxMenu"
      />

      <ConfirmDialog
        v-if="integration"
        :message="(integration.mode === 'merge' ? i18n.conflict.mergePrompt : i18n.conflict.rebasePrompt).replace('{branch}', integration.branch)"
        :confirm-label="integration.mode === 'merge' ? i18n.branches.merge : i18n.branches.rebaseOnto"
        :confirm-disabled="integrationPending"
        @close="closeIntegration"
        @confirm="confirmIntegration"
      >
        <ConflictPreview
          :reference="integration.reference"
          :mode="integration.mode"
          @pending="integrationPending = $event"
        />
      </ConfirmDialog>

      <ConfirmDialog
        v-if="deletePlan"
        :message="worktreeTargets.length
          ? i18n.branches.deleteWorktreeQuestion
          : deletePlan.targets.length > 1
            ? `Delete ${deletePlan.targets.length} local branches?`
            : `Delete local branch '${deletePlan.targets[0].name}'?`"
        :items="deletePlan.targets.length > 1 ? deletePlan.targets.map((target) => target.name) : undefined"
        :confirm-label="worktreeTargets.length
          ? deletePlan.targets.length === 1 ? i18n.branches.deleteWithWorktree : i18n.branches.deleteWithWorktrees
          : 'Delete'"
        :cancel-label="worktreeTargets.length ? i18n.branches.cancelWorktreeDeletion : undefined"
        danger
        @close="deletePlan = null"
        @confirm="executeBranchDeletion(deletePlan, false)"
      >
        <div v-if="worktreeTargets.length" class="worktree-delete-preview">
          <section v-for="{ name, worktree } in worktreeTargets" :key="name">
            <template v-if="worktree">
              <strong>{{ name }}</strong>
              <p class="worktree-delete-path">{{ worktree.path }}</p>
              <p v-if="worktree.unmerged">{{ i18n.branches.deleteWorktreeUnmerged }}</p>
              <p>{{ worktree.files.length ? i18n.branches.deleteWorktreeChanges : i18n.branches.deleteWorktreeClean }}</p>
              <ul v-if="worktree.files.length">
                <li v-for="file in worktree.files" :key="file">{{ file }}</li>
              </ul>
            </template>
          </section>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        v-if="worktreeDeleteErrors.length"
        :message="i18n.branches.deleteWorktreeFailed"
        cancel-label=""
        @close="worktreeDeleteErrors = []"
        @confirm="worktreeDeleteErrors = []"
      >
        <ul class="worktree-delete-preview" role="alert">
          <li v-for="error in worktreeDeleteErrors" :key="error">{{ error }}</li>
        </ul>
      </ConfirmDialog>

      <ConfirmDialog
        v-if="forceDeletePlan && !worktreeDeleteErrors.length"
        :message="forceDeletePlan.targets.length > 1
          ? `${forceDeletePlan.targets.length} branches are not fully merged. Force delete anyway?`
          : `Branch '${forceDeletePlan.targets[0].name}' is not fully merged. Force delete anyway?`"
        :items="forceDeletePlan.targets.length > 1 ? forceDeletePlan.targets.map((target) => target.name) : undefined"
        confirm-label="Force Delete"
        danger
        @close="forceDeletePlan = null"
        @confirm="executeBranchDeletion(forceDeletePlan, true)"
      />

      <RenameBranchDialog
        v-if="showRenameDialog && targetBranch"
        :old-name="targetBranch.name"
        @close="showRenameDialog = false; targetBranch = null"
        @confirm="confirmRename"
      />

      <div
        v-if="tagCtxMenu"
        class="ctx-menu"
        :style="{ left: tagCtxMenu.x + 'px', top: tagCtxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="tagCtxHeader" class="ctx-header ctx-header--name">{{ tagCtxHeader }}</div>
        <button
          class="ctx-item"
          :disabled="!hasRemote"
          @click="handlePushTagCtx"
        >{{ selectedTags.length > 1 ? `Push ${selectedTags.length} Tags` : i18n.branches.pushTag }}</button>
        <div class="ctx-separator" />
        <button
          class="ctx-item ctx-danger"
          @click="handleDeleteTagCtx"
        >{{ selectedTags.length > 1 ? `Delete ${selectedTags.length} Tags` : i18n.branches.deleteTag }}</button>
      </div>
      <div
        v-if="tagCtxMenu"
        class="ctx-backdrop"
        @click="closeTagCtxMenu"
        @contextmenu.prevent="closeTagCtxMenu"
      />

      <ConfirmDialog
        v-if="showDeleteTagConfirm && targetTags.length"
        :message="targetTags.length > 1
          ? `Delete ${targetTags.length} tags?`
          : `Delete tag '${targetTags[0].name}'?`"
        :items="targetTags.length > 1 ? targetTags.map((t) => t.name) : undefined"
        confirm-label="Delete"
        danger
        :checkbox-label="hasRemote ? `Also delete on remote '${remotes[0]}'` : undefined"
        @close="showDeleteTagConfirm = false; targetTags = []"
        @confirm="confirmDeleteTag"
      />

      <ConfirmDialog
        v-if="showForcePushTagConfirm && forcePushTagTargets.length"
        :message="forcePushTagTargets.length > 1
          ? i18n.branches.forcePushTagsConfirm.replace('{n}', String(forcePushTagTargets.length))
          : i18n.branches.forcePushTagConfirm.replace('{name}', forcePushTagTargets[0].name)"
        :items="forcePushTagTargets.length > 1 ? forcePushTagTargets.map((t) => t.name) : undefined"
        :confirm-label="i18n.branches.forcePushTag"
        danger
        @close="showForcePushTagConfirm = false; forcePushTagTargets = []"
        @confirm="confirmForcePushTag"
      />

      <ConfirmDialog
        v-if="showSyncTagsConfirm"
        :message="i18n.branches.syncTagsConfirm.replace('{remote}', remotes[0] ?? 'origin')"
        :confirm-label="i18n.branches.syncTags"
        danger
        @close="showSyncTagsConfirm = false"
        @confirm="handleSyncTags"
      />

      <div
        v-if="remoteCtxMenu"
        class="ctx-menu"
        :style="{ left: remoteCtxMenu.x + 'px', top: remoteCtxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="remoteCtxHeader" class="ctx-header ctx-header--name">{{ remoteCtxHeader }}</div>
        <button class="ctx-item ctx-item--keyed" @click="handleCheckoutRemoteCtx">
          <span>{{ i18n.branches.checkout }}</span><span class="ctx-hotkey">Ctrl+G</span>
        </button>
        <div class="ctx-separator" />
        <button class="ctx-item ctx-item--keyed" @click="handleMergeRemoteCtx">
          <span>{{ i18n.branches.merge }}</span><span class="ctx-hotkey">Ctrl+M</span>
        </button>
        <button class="ctx-item ctx-item--keyed" @click="handleRebaseRemoteCtx">
          <span>{{ i18n.branches.rebaseOnto }}</span><span class="ctx-hotkey">Ctrl+D</span>
        </button>
        <div class="ctx-separator" />
        <button
          class="ctx-item ctx-danger"
          @click="handleDeleteRemoteCtx"
        >{{ selectedRemoteBranches.length > 1 ? `${i18n.branches.deleteRemoteBranch} (${selectedRemoteBranches.length})` : i18n.branches.deleteRemoteBranch }}</button>
      </div>
      <div
        v-if="remoteCtxMenu"
        class="ctx-backdrop"
        @click="closeRemoteCtxMenu"
        @contextmenu.prevent="closeRemoteCtxMenu"
      />

      <ConfirmDialog
        v-if="showDeleteRemoteConfirm && targetRemoteBranches.length"
        :message="targetRemoteBranches.length > 1
          ? `Delete ${targetRemoteBranches.length} remote branches?`
          : `Delete remote branch '${targetRemoteBranches[0].name}'?`"
        :items="targetRemoteBranches.length > 1 ? targetRemoteBranches.map((b) => b.name) : undefined"
        confirm-label="Delete"
        danger
        @close="showDeleteRemoteConfirm = false; targetRemoteBranches = []"
        @confirm="confirmDeleteRemote"
      />

      <!-- Remote management context menu -->
      <div
        v-if="remoteMgmtCtxMenu"
        class="ctx-menu"
        :style="{ left: remoteMgmtCtxMenu.x + 'px', top: remoteMgmtCtxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="ctxRemote" class="ctx-header ctx-header--name">{{ ctxRemote.name }}</div>
        <button class="ctx-item" @click="handleFetchRemoteCtx(false)">{{ i18n.branches.fetchRemote }}</button>
        <button class="ctx-item" @click="handleFetchRemoteCtx(true)">{{ i18n.branches.fetchPrune }}</button>
        <div class="ctx-separator" />
        <button class="ctx-item" @click="openEditRemoteUrl">{{ i18n.branches.editRemoteUrl }}</button>
        <button class="ctx-item" @click="openRenameRemote">{{ i18n.branches.renameRemote }}</button>
        <div class="ctx-separator" />
        <button class="ctx-item ctx-danger" @click="handleRemoveRemoteCtx">{{ i18n.branches.removeRemote }}</button>
      </div>
      <div
        v-if="remoteMgmtCtxMenu"
        class="ctx-backdrop"
        @click="closeRemoteMgmtCtxMenu"
        @contextmenu.prevent="closeRemoteMgmtCtxMenu"
      />

      <RemoteDialog
        v-if="showRemoteDialog"
        :mode="remoteDialogMode"
        :name="remoteDialogTarget?.name"
        :url="remoteDialogTarget?.url"
        @close="showRemoteDialog = false; remoteDialogTarget = null"
        @confirm="confirmRemoteDialog"
      />

      <ConfirmDialog
        v-if="showRemoveRemoteConfirm && remoteDialogTarget"
        :message="`Remove remote '${remoteDialogTarget.name}'?`"
        confirm-label="Remove"
        danger
        @close="showRemoveRemoteConfirm = false; remoteDialogTarget = null"
        @confirm="confirmRemoveRemote"
      />

      <SetUpstreamDialog
        v-if="showSetUpstreamDialog && upstreamBranch"
        :branch="upstreamBranch.name"
        :current="upstreamBranch.upstream"
        :remote-branches="remoteBranchNames"
        @close="showSetUpstreamDialog = false; upstreamBranch = null"
        @confirm="confirmSetUpstream"
      />

      <div
        v-if="stashCtxMenu"
        class="ctx-menu"
        :style="{ left: stashCtxMenu.x + 'px', top: stashCtxMenu.y + 'px' }"
        @click.stop
      >
        <div v-if="stashCtxHeader" class="ctx-header ctx-header--name">{{ stashCtxHeader }}</div>
        <button class="ctx-item" @click="openStashPreview(ctxStash)">{{ i18n.stashPreview.title }}</button>
        <button class="ctx-item" @click="openStashPreview(ctxStash, 'head')">{{ i18n.stashPreview.head }}</button>
        <button class="ctx-item" :disabled="!canCompareStashWithCommit" @click="openStashPreview(ctxStash, 'selected')">
          {{ i18n.stashPreview.selected }}
        </button>
        <div class="ctx-separator" />
        <button class="ctx-item" @click="handleStashApplyCtx">{{ i18n.branches.apply }}</button>
        <button class="ctx-item" @click="handleStashPopCtx">{{ i18n.branches.pop }}</button>
        <button class="ctx-item" @click="handlePopWithIndex">{{ i18n.branches.popWithIndex }}</button>
        <div class="ctx-separator" />
        <button class="ctx-item ctx-danger" @click="handleStashDropCtx">{{ i18n.branches.drop }}</button>
      </div>
      <div
        v-if="stashCtxMenu"
        class="ctx-backdrop"
        @click="closeStashCtxMenu"
        @contextmenu.prevent="closeStashCtxMenu"
      />

      <ConfirmDialog
        v-if="showDropStashConfirm && targetStash"
        :message="`Drop stash '${targetStash.message}'?`"
        confirm-label="Drop"
        danger
        @close="showDropStashConfirm = false; targetStash = null"
        @confirm="confirmDropStash"
      />

      <StashSaveDialog
        v-if="showStashSaveDialog"
        @close="showStashSaveDialog = false"
        @confirm="confirmStashSave"
      />

      <CreateBranchDialog
        v-if="showCreateBranchDialog"
        :default-start="createBranchStart"
        @close="showCreateBranchDialog = false"
        @confirm="confirmCreateBranch"
      />
    </Teleport>
  </div>
</template>

<style scoped>
.worktree-delete-preview {
  display: grid;
  gap: 12px;
  max-height: 280px;
  overflow: auto;
  margin: 8px 0 0;
  padding: 8px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  font-size: var(--font-size-sm);
  overflow-wrap: anywhere;
}

.worktree-delete-preview p {
  margin: 4px 0;
}

.worktree-delete-preview ul {
  margin: 4px 0;
  padding-inline-start: 18px;
}

.worktree-delete-preview li,
.worktree-delete-path {
  white-space: pre-wrap;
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
.branch-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.filter-input {
  width: 120px;
  margin-left: auto;
  padding: 2px 6px;
  font-size: var(--font-size-xs);
  border-color: var(--border);
}

.sections {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}

.section {
  margin-bottom: 2px;
}

.section-header {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  cursor: pointer;
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  user-select: none;
}
.section-header:hover {
  background: var(--bg-hover);
}

.chevron {
  transition: transform 0.15s;
  flex-shrink: 0;
}
.chevron.expanded {
  transform: rotate(90deg);
}

.section-title {
  flex: 1;
}

.section-count {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  font-weight: 400;
}

.section-action {
  margin-left: 6px;
  width: 16px;
  height: 16px;
  line-height: 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border-subtle);
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
}

.section-action:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.section-items {
  padding: 2px 0;
}

.branch-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px 3px 24px;
  cursor: pointer;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  user-select: none;
}
.branch-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.branch-item.selected {
  background: var(--bg-surface);
  color: var(--text-primary);
}
.branch-item.current {
  color: var(--accent);
  font-weight: 600;
}
.worktrees-header {
  width: 100%;
  border: 0;
  background: transparent;
  text-align: left;
  font-family: inherit;
}
.worktree-row {
  width: 100%;
  min-height: 34px;
  height: auto;
  padding-block: 4px;
  border: 0;
  background: transparent;
  text-align: left;
  font-family: inherit;
}
.worktree-row[aria-current="true"] { background: var(--bg-surface); }
.worktree-row:disabled { cursor: default; }
.worktree-row-label {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  line-height: 1.3;
}
.worktree-row-path {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.worktree-row-state {
  flex: none;
  color: var(--text-muted);
  font-size: var(--font-size-xs);
}
.worktree-row-state.dirty { color: var(--yellow); }
.branch-arrow {
  flex-shrink: 0;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  color: var(--text-muted);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.1s;
}
.branch-item.current .branch-arrow {
  opacity: 1;
  color: var(--accent);
}

.bp-icon--branch {
  color: var(--green);
}
.bp-icon--remote {
  color: var(--text-muted);
}
.bp-icon--remote-mgmt {
  color: var(--text-muted);
}
.bp-icon--tag {
  color: var(--yellow);
}
.bp-icon--stash {
  color: var(--purple);
}

.branch-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Метка «локальная» у ветки без upstream и шапка контекстного меню —
   опциональные хуки: скрыты, скин включает их через
   :root[data-skin="<id>"] .класс { display: … } */
.no-upstream-label,
.ctx-header {
  display: none;
}

/* Remotes-секция: имя remote не растягивается, URL приглушённо справа */
.remote-mgmt-item .branch-name {
  flex: 0 0 auto;
}
.remote-url {
  flex: 1;
  min-width: 0;
  margin-left: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-xs);
  color: var(--text-muted);
  text-align: right;
}

.ahead-badge, .behind-badge {
  font-size: var(--font-size-xs);
  padding: 0 4px;
  border-radius: 8px;
  line-height: 16px;
}
.ahead-badge {
  background: rgba(166, 227, 161, 0.15);
  color: var(--green);
}
.ahead-badge::before { content: "\2191"; }
.behind-badge {
  background: rgba(243, 139, 168, 0.15);
  color: var(--red);
}
.behind-badge::before { content: "\2193"; }

/* Бейдж расхождения тега с remote */
.tag-sync-badge {
  margin-left: auto;
  font-size: var(--font-size-xs);
  padding: 0 5px;
  border-radius: 8px;
  line-height: 16px;
  white-space: nowrap;
}
.tag-sync--diverged {
  background: rgba(250, 179, 135, 0.18);
  color: var(--peach, #fab387);
}
.tag-sync--local_only {
  background: rgba(137, 180, 250, 0.15);
  color: var(--blue, #89b4fa);
}
.tag-sync--remote_only {
  background: rgba(148, 226, 213, 0.15);
  color: var(--teal, #94e2d5);
}

.stash-item {
  align-items: flex-start;
}
.stash-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  overflow: hidden;
}
.stash-date {
  font-size: var(--font-size-xs);
  color: var(--text-muted);
}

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
.ctx-item:hover:not(:disabled) {
  background: var(--bg-hover);
}
.ctx-item:disabled {
  color: var(--text-muted);
  cursor: default;
}
.ctx-danger {
  color: var(--red);
}
.ctx-danger:hover:not(:disabled) {
  background: rgba(243, 139, 168, 0.1);
}
.ctx-separator {
  height: 0;
  border-top: 1px solid var(--border);
  margin: 0;
}
.ctx-item--keyed {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}
.ctx-hotkey {
  font-size: var(--font-size-xs, 11px);
  color: var(--text-muted);
  white-space: nowrap;
}

.section-add-btn {
  margin-left: auto;
  width: 16px;
  height: 16px;
  line-height: 14px;
  text-align: center;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  border-radius: 3px;
  font-size: 13px;
}
.section-add-btn:hover {
  background: var(--bg-tertiary);
  color: var(--text-primary);
}
.section-fetch-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.section-fetch-btn + .section-add-btn {
  margin-left: 0;
}
</style>
