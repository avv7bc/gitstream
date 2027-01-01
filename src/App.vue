<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted, defineAsyncComponent } from "vue";
import { useSqlSources } from "@/composables/useSqlSources";
import AppToolbar from "./components/AppToolbar.vue";
import RepositoryTabs from "./components/RepositoryTabs.vue";
import RepositoriesPanel from "./components/RepositoriesPanel.vue";
import BranchPanel from "./components/BranchPanel.vue";
import StashPreview from "./components/StashPreview.vue";
import CommitGraph from "./components/CommitGraph.vue";
import CommitDetails from "./components/CommitDetails.vue";
import FileList from "./components/FileList.vue";
import StagingPanel from "./components/StagingPanel.vue";
import SideBySideDiffView from "./components/SideBySideDiffView.vue";
import StatusBar from "./components/StatusBar.vue";
import ConflictToast from "./components/toasts/ConflictToast.vue";
import SyncToast from "./components/toasts/SyncToast.vue";
import PullToast from "./components/toasts/PullToast.vue";
import UpdatePanel from "./components/UpdatePanel.vue";
import ToastCard from "./components/toasts/ToastCard.vue";
import { useToasts } from "@/composables/useToast";
import CommitDialog from "./components/dialogs/CommitDialog.vue";
import PushDialog from "./components/dialogs/PushDialog.vue";
import PullDialog from "./components/dialogs/PullDialog.vue";
import CheckoutDialog from "./components/dialogs/CheckoutDialog.vue";
import CheckoutRemoteDialog from "./components/dialogs/CheckoutRemoteDialog.vue";
import ConfirmDialog from "./components/dialogs/ConfirmDialog.vue";
import DiscardDialog from "./components/dialogs/DiscardDialog.vue";
import SettingsDialog from "./components/dialogs/SettingsDialog.vue";
import CredentialDialog from "./components/dialogs/CredentialDialog.vue";
import FileHistoryDialog from "./components/dialogs/FileHistoryDialog.vue";
import { useFileHistory } from "./composables/useFileHistory";
import BlameDialog from "./components/dialogs/BlameDialog.vue";
import { useBlame } from "./composables/useBlame";
import StatsDialog from "./components/dialogs/StatsDialog.vue";
import SquashDialog from "./components/dialogs/SquashDialog.vue";
import RewordDialog from "./components/dialogs/RewordDialog.vue";
import FileCompareDialog from "./components/dialogs/FileCompareDialog.vue";
import AddTagDialog from "./components/dialogs/AddTagDialog.vue";
import StashSaveDialog from "./components/dialogs/StashSaveDialog.vue";
import RecoveryDialog from "./components/dialogs/RecoveryDialog.vue";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useUpdate } from "@/composables/useUpdate";
import type { CommitInfo, StashEntry, StashPreviewMode } from "@/types";
import { useFileCompare } from "@/composables/useFileCompare";
import { useRepo } from "@/composables/useRepo";
import { useFiles } from "@/composables/useFiles";
import { useBranches } from "@/composables/useBranches";
import { useLog } from "@/composables/useLog";
import { useIndexActivity } from "@/composables/useIndexActivity";
import { useDiff } from "@/composables/useDiff";
import { useRemote } from "@/composables/useRemote";
import { useSettings } from "@/composables/useSettings";
import { usePullNotice, type PullMode, type PullRequest, type PullTarget } from "@/composables/usePull";
import { useConflicts } from "@/composables/useConflicts";
import { useAuth } from "./composables/useAuth";
import { useI18n } from "./composables/useI18n";
import { useSync } from "./composables/useSync";
import { toggleLog, logError, logNotice, repoNetworkOps } from "@/composables/useProgress";
import { useSkin } from "@/composables/useSkin";
import { useMail } from "@/composables/useMail";
import { createRepoPoll, handleWindowClose, inTray } from "@/composables/tray";
import { clearMailBadge, trayBadge } from "@/composables/mailBadge";
import MailToolbar from "./components/mail/MailToolbar.vue";
import MailFilters from "./components/mail/MailFilters.vue";
import MailStatusBar from "./components/mail/MailStatusBar.vue";
import MailWorkspace from "./components/mail/MailWorkspace.vue";
import MailWizard from "./components/mail/MailWizard.vue";
import MailAccountDialog from "./components/mail/MailAccountDialog.vue";
import { useRepoTabs, type RepositoryTab } from "@/composables/useRepoTabs";
import { GRAPH_ROW_HEIGHT } from "@/utils/graphWindow";
import { LAYOUTS, type LayoutAction } from "@/layouts";

const {
  repoPath, worktreeParentPath, onRepoOpened, onRepoLeaving, restoreLastRepo, refreshInfo,
  captureIdleSelection, cancelPendingOpen, closeRepo,
} = useRepo();
const { tabs, openTab, closeTab, saveView, readView } = useRepoTabs();
const openingTab = ref<string | null>(null);
const restoringRepo = ref(false);
const fileList = ref<InstanceType<typeof FileList> | null>(null);
const restoreFile = ref<{ commit: string; path: string }>();
let activeViewPath: string | null = null;
let restoreGeneration = 0;
let activationGeneration = 0;
let viewSaveTimer: ReturnType<typeof setTimeout> | undefined;
let viewport = { scrollTop: 0, searchScrollTop: 0 };
const { refresh: refreshFiles, selectedFile, selectedPaths, allPaths, files, stageFiles, unstageFiles } = useFiles();
const { refresh: refreshBranches, createTag, stashSave, stashes, branches, remotes } = useBranches();
const {
  refresh: refreshLog, selectedCommit, commits, graphStart, readGraphRange, squashCommits, rewordCommit, clearSearch,
  historyQuery, restoreCommit, restoreHistoryQuery,
} = useLog();
const { clearDiff, diffContext, diffFile } = useDiff();
const { indexBusy } = useIndexActivity();
const { pull, push, fetchRemote, fetchAll, fetchInBackground, isBusy: remoteBusy } = useRemote();
const { target: compareTarget, close: closeFileCompare } = useFileCompare();
const { refresh: refreshConflicts, repoState } = useConflicts();
const { current: authPrompt } = useAuth();
const { i18n } = useI18n();
const { notice: pullNotice } = usePullNotice();
const { situation } = useSync();
const { toasts, dismissToast } = useToasts();
const { startUpdateChecks, installAndRestart } = useUpdate();
const updateBlocked = computed(() => indexBusy.value || remoteBusy.value || repoNetworkOps.value.size > 0);

function applyUpdate() {
  return installAndRestart(() => updateBlocked.value, async () => {
    if (!await closeComposer()) return false;
    persistActiveView();
    await flushSettings();
    return true;
  });
}

// Список источников общий, остальные панели зависят от выбранного источника.
const mailToolbar = ref<InstanceType<typeof MailToolbar> | null>(null);
const mailWorkspace = ref<InstanceType<typeof MailWorkspace> | null>(null);
const mailWizardDialog = ref<InstanceType<typeof MailWizard> | null>(null);
const accountDialog = ref<InstanceType<typeof MailAccountDialog> | null>(null);
const { mailActive, wizardOpen: mailWizard, settingsAccount, accountOf, start: startMail, syncSelection, syncAll, accounts, closeComposer } = useMail();
const SqlWorkspace = defineAsyncComponent(() => import("./components/sql/SqlWorkspace.vue"));
const { activeSql, sqlSettings, sqlRemoving, sqlModalBusy } = useSqlSources();
const sourceWorkspace = computed(() => mailActive.value || !!activeSql.value);
const mailSettings = computed(() => (settingsAccount.value ? accountOf(settingsAccount.value) : undefined));
const mailDialogOpen = computed(() => mailWizard.value || !!mailSettings.value || !!mailWorkspace.value?.blocking);

async function revealMailCommit(oid: string) {
  previewStash.value = null;
  await nextTick();
  if (graphRef.value) graphRef.value.reveal(oid);
  else selectedCommit.value = oid;
}

async function onMailPatched(path: string, oid: string) {
  const sameRepo = path === repoPath.value;
  if (!(await repositoriesPanelRef.value?.openRepoPath(path))) return;
  if (sameRepo) await refreshAll();
  await revealMailCommit(oid);
}
const previewStash = ref<StashEntry | null>(null);
const stashPreviewMode = ref<StashPreviewMode>("saved");
watch(repoPath, () => { previewStash.value = null; });

function showStashPreview(stash: StashEntry, mode: StashPreviewMode) {
  if (!previewStash.value) selectedFile.value = null;
  stashPreviewMode.value = mode;
  previewStash.value = stash;
}

const selectedFileStatus = computed(() => files.value.find(file => {
  if (file.path !== selectedFile.value) return false;
  if (!showStagingPanel.value) return true;
  return diffContext.value === "staged"
    ? file.staged === "staged" || file.staged === "partial"
    : file.staged === "unstaged" || file.staged === "partial";
}) ?? null);
const canStageGlobal = computed(
  () => !!selectedFileStatus.value && selectedFileStatus.value.staged !== "staged",
);
const canUnstageGlobal = computed(
  () =>
    !!selectedFileStatus.value &&
    (selectedFileStatus.value.staged === "staged" ||
      selectedFileStatus.value.staged === "partial"),
);

async function refreshAll(minimumGraphRows = 0, restoreOid?: string | null) {
  const path = repoPath.value;
  await Promise.all([
    refreshFiles().then(changed => {
      if (path === repoPath.value) return refreshBranches(undefined, changed === undefined ? undefined : files.value.length > 0);
    }),
    refreshLog(undefined, minimumGraphRows, restoreOid, Math.floor(viewport.scrollTop / GRAPH_ROW_HEIGHT)),
    refreshConflicts(),
    // HEAD и текущая ветка (StatusBar, Push-диалог) меняются после коммита и
    // checkout — без этого repoInfo оставался от момента открытия репозитория.
    refreshInfo().catch(() => undefined),
  ]);
}

// После checkout: сбрасываем selectedCommit, чтобы refreshLog выбрал HEAD
// новой ветки. Сбрасываем всегда (включая worktree-режим): если новая ветка
// чистая (нет изменений рабочего дерева), worktree-режим даёт пустую панель
// Files — пользователю не видно никаких файлов.
async function onBranchCheckedOut() {
  selectedCommit.value = inlineCommit.value ? "__worktree__" : null;
  await refreshAll();
}

function persistActiveView() {
  clearTimeout(viewSaveTimer);
  if (!activeViewPath || activeViewPath !== repoPath.value) return;
  viewport = graphRef.value?.captureViewport() ?? viewport;
  saveView(activeViewPath, {
    commit: selectedCommit.value,
    file: selectedFile.value,
    side: diffContext.value,
    ...viewport,
    minimumRows: Math.max(
      graphStart.value + commits.value.findIndex(row => row.oid === selectedCommit.value) + 1,
      Math.ceil(viewport.scrollTop / GRAPH_ROW_HEIGHT) + 64,
    ),
    query: historyQuery.value,
  });
}

function queueViewSave() {
  if (!activeViewPath) return;
  clearTimeout(viewSaveTimer);
  viewSaveTimer = setTimeout(persistActiveView, 150);
}

function onGraphViewportChanged() {
  viewport = graphRef.value?.captureViewport() ?? viewport;
  queueViewSave();
}

watch([selectedCommit, selectedFile, diffContext, historyQuery], queueViewSave, { flush: "post" });
watch(mailActive, active => { if (active) activeSql.value = null; });
watch(sourceWorkspace, async active => {
  if (active) {
    persistActiveView();
    return;
  }
  if (!activeViewPath || activeViewPath !== repoPath.value || restoringRepo.value) return;
  const savedViewport = { ...viewport };
  await nextTick();
  if (!sourceWorkspace.value && !restoringRepo.value) {
    graphRef.value?.restoreViewport(savedViewport.scrollTop, savedViewport.searchScrollTop);
  }
}, { flush: "sync" });

const detachRepoLeaving = onRepoLeaving(() => {
  persistActiveView();
  activeViewPath = null;
  ++restoreGeneration;
  restoringRepo.value = false;
  restoreFile.value = undefined;
});

const detachRepoOpened = onRepoOpened(async () => {
  const path = repoPath.value;
  if (!path) return;
  const generation = ++restoreGeneration;
  const isCurrent = () => repoPath.value === path && generation === restoreGeneration;
  persistActiveView();
  activeViewPath = null;
  restoringRepo.value = true;
  const saved = readView(path);
  const name = repositoriesPanelRef.value?.nameForPath(path);
  openTab(path, worktreeParentPath.value, name);
  mailActive.value = false;
  activeSql.value = null;
  viewport = { scrollTop: saved?.scrollTop ?? 0, searchScrollTop: saved?.searchScrollTop ?? 0 };
  restoreFile.value = saved?.commit && saved.file ? { commit: saved.commit, path: saved.file } : undefined;
  selectedCommit.value = inlineCommit.value ? "__worktree__" : null;
  selectedFile.value = null;
  clearDiff();
  try {
    await refreshAll(saved?.minimumRows, saved?.commit);
    if (!isCurrent()) return;
    if (saved?.commit) await restoreCommit(saved.commit);
    if (!isCurrent()) return;
    if (saved?.query && saved.query !== historyQuery.value) {
      await restoreHistoryQuery(
        saved.query,
        Math.ceil(saved.searchScrollTop / GRAPH_ROW_HEIGHT) + 64,
        !saved.commit || saved.commit !== selectedCommit.value,
      );
    }
    if (!isCurrent()) return;

    await nextTick();
    if (!isCurrent()) return;
    graphRef.value?.restoreViewport(saved?.scrollTop ?? 0, saved?.searchScrollTop ?? 0);
    if (saved?.file && (selectedCommit.value === "__worktree__" || !selectedCommit.value)
        && (!saved.commit || saved.commit === "__worktree__")) {
      const matching = files.value.filter(file => file.path === saved.file);
      const hasStaged = matching.some(file => file.staged === "staged" || file.staged === "partial");
      const hasUnstaged = matching.some(file => file.staged === "unstaged" || file.staged === "partial");
      if (matching.length || allPaths.value.includes(saved.file)) {
        selectedFile.value = saved.file;
        selectedPaths.value = [saved.file];
        try {
          await diffFile(saved.file, hasStaged && (!hasUnstaged || saved.side === "staged"));
        } catch (error) {
          if (isCurrent()) logError(String(error));
        }
      }
    } else {
      await fileList.value?.waitForSelection();
    }
    if (!isCurrent()) return;
    activeViewPath = path;
    persistActiveView();
    void autoFetchOnOpen();
  } finally {
    if (isCurrent()) {
      restoringRepo.value = false;
      restoreFile.value = undefined;
    }
  }
});

// Remote по умолчанию для авто-fetch: remote текущей ветки (upstream вида
// "origin/main") → "origin" → первый из списка. Нет remote'ов → null.
function pickDefaultRemote(): string | null {
  const list = remotes.value;
  if (!list.length) return null;
  const up = branches.value.find((b) => b.is_current)?.upstream;
  const upRemote = up ? list.find((r) => up.startsWith(r + "/")) : null;
  return upRemote ?? (list.includes("origin") ? "origin" : list[0]);
}

const { backgroundFetchMinutes, closeToTray, flushSettings } = useSettings();
const autoFetchedRepos = new Set<string>();
const backgroundFetchErrors = ref(new Set<string>());
const fetchTargets = new Map<string, string>();

function rememberFetchTarget(path: string) {
  const remote = pickDefaultRemote();
  if (remote) fetchTargets.set(path, remote);
  else fetchTargets.delete(path);
}

watch([branches, remotes], () => {
  if (repoPath.value && activeViewPath === repoPath.value) rememberFetchTarget(repoPath.value);
});

async function autoFetchOnOpen() {
  const path = repoPath.value;
  if (!path) return;
  rememberFetchTarget(path);
  if (!autoFetchedRepos.has(path)) await runBackgroundFetch(path);
}

async function runBackgroundFetch(path: string) {
  const remote = fetchTargets.get(path);
  const pending = remote && fetchInBackground(path, remote);
  if (!pending) return;
  autoFetchedRepos.add(path);
  try {
    await pending;
    backgroundFetchErrors.value.delete(path);
  } catch {
    backgroundFetchErrors.value.add(path);
    return;
  }
  if (!inTray.value && repoPath.value === path && !restoringRepo.value) await refreshAll().catch(() => undefined);
}

watch(backgroundFetchMinutes, (minutes, _, onCleanup) => {
  if (!minutes) return;
  const timer = setInterval(() => {
    for (const tab of tabs.value) void runBackgroundFetch(tab.path);
  }, minutes * 60_000);
  onCleanup(() => clearInterval(timer));
}, { immediate: true });

const incomingCommits = computed(() => branches.value.find((b) => b.is_current)?.behind ?? 0);

async function handleRepoAdded(path: string) {
  await repositoriesPanelRef.value?.openRepoPath(path);
}

async function activateTab(tab: RepositoryTab) {
  if (tab.path === repoPath.value && !mailActive.value) {
    activeSql.value = null;
    if (openingTab.value && openingTab.value !== tab.path) {
      ++activationGeneration;
      cancelPendingOpen();
      openingTab.value = null;
    }
    return true;
  }
  const generation = ++activationGeneration;
  openingTab.value = tab.path;
  try {
    return await repositoriesPanelRef.value?.openRepoPath(tab.path, undefined, tab.worktreeParent) ?? false;
  } finally {
    if (generation === activationGeneration) openingTab.value = null;
  }
}

async function removeTab(path: string) {
  const neighbor = closeTab(path);
  fetchTargets.delete(path);
  if (openingTab.value === path && repoPath.value !== path) {
    ++activationGeneration;
    cancelPendingOpen();
    openingTab.value = null;
  }
  if (repoPath.value !== path) return;
  if (sourceWorkspace.value) {
    closeRepo();
    return;
  }
  if (!neighbor || !await activateTab(neighbor)) {
    if (repoPath.value === path && !tabs.value.some(tab => tab.path === path)) closeRepo();
  }
}

watch(repoPath, (val) => {
  if (!val) {
    // Репозиторий закрыт/удалён: чистим выделение и дифф (модульные
    // синглтоны от предыдущего репо), иначе панель Changes показывает
    // старый дифф. refreshAll сбросит списки файлов/веток/лога.
    selectedCommit.value = null;
    selectedFile.value = null;
    clearDiff();
    refreshAll();
  }
});

const { open: fileHistoryOpen, close: closeFileHistory } = useFileHistory();
const { open: blameOpen, close: closeBlame } = useBlame();
const showCommitDialog = ref(false);
const showStashSaveDialog = ref(false);
const showRecoveryDialog = ref(false);
const showPushDialog = ref(false);
const showPullDialog = ref(false);
const pullSyncTarget = ref<Pick<PullTarget, "branch" | "reference"> | null>(null);
const pullInitialMode = ref<PullMode | null>(null);
const showCheckoutDialog = ref(false);
const checkoutRemoteTarget = ref<string | null>(null);
const showConfirmDialog = ref(false);
const showDiscardDialog = ref(false);
const showSettingsDialog = ref(false);
const showStatsDialog = ref(false);
const showAddTagDialog = ref(false);
const addTagTarget = ref<{ oid: string; subject: string } | null>(null);
const squashPayload = ref<{ oids: string[]; commits: CommitInfo[] } | null>(null);
const rewordPayload = ref<{ oid: string; message: string; isHead: boolean } | null>(null);
const graphRef = ref<InstanceType<typeof CommitGraph> | null>(null);

async function onSquash(payload: { oids: string[] }) {
  // Squash доступен только непрерывному диапазону от первой строки графа.
  try {
    const rows = await readGraphRange(0, payload.oids.length, row => row);
    if (payload.oids.every((oid, i) => rows[i]?.oid === oid)) {
      squashPayload.value = { oids: payload.oids, commits: rows };
    }
  } catch (error) {
    logError(String(error));
  }
}

function onReword(payload: { oid: string; message: string; isHead: boolean }) {
  rewordPayload.value = payload;
}

async function doReword(message: string) {
  if (!rewordPayload.value) return;
  const { oid } = rewordPayload.value;
  rewordPayload.value = null;
  try {
    const newOid = await rewordCommit(oid, message);
    await refreshAll();
    if (newOid) selectedCommit.value = newOid;
  } catch (e) {
    logError(String(e));
  } finally {
    graphRef.value?.focus();
  }
}

async function doSquash(message: string) {
  if (!squashPayload.value) return;
  const { oids } = squashPayload.value;
  squashPayload.value = null;
  try {
    await squashCommits(oids, message);
    await refreshAll();
  } catch (e) {
    logError(String(e));
  }
}

function openAddTag(target: { oid: string; subject: string } | null) {
  addTagTarget.value = target;
  showAddTagDialog.value = true;
}

async function handleCreateTag(payload: {
  name: string;
  message: string | null;
  force: boolean;
}) {
  const target = addTagTarget.value?.oid ?? null;
  showAddTagDialog.value = false;
  try {
    await createTag(payload.name, payload.message, target, payload.force);
    await refreshAll();
  } catch (e) {
    logError(String(e));
  }
  addTagTarget.value = null;
}

async function handleStashSave(payload: { message: string | null; includeUntracked: boolean }) {
  showStashSaveDialog.value = false;
  try {
    await stashSave(payload.message, payload.includeUntracked);
    await refreshAll();
  } catch (e) {
    logError(String(e));
  }
}

function openPullDialog(mode: PullMode | null = null, target: typeof pullSyncTarget.value = null) {
  pullInitialMode.value = mode;
  pullSyncTarget.value = target;
  showPullDialog.value = true;
}

const pullInFlight = ref(false);

async function handlePullRequest(request: PullRequest) {
  const path = repoPath.value;
  showPullDialog.value = false;
  pullInFlight.value = true;
  try {
    if (await pull(request) && path && request.target.remote === pickDefaultRemote()) {
      backgroundFetchErrors.value.delete(path);
    }
    if (repoPath.value === path) await refreshAll();
  } finally {
    pullInFlight.value = false;
  }
}
async function handleFetchRequest(remote: string) {
  const path = repoPath.value;
  showPullDialog.value = false;
  if (!path) return;
  document.body.style.cursor = "wait";
  try {
    if (await fetchRemote(remote) && remote === pickDefaultRemote()) {
      backgroundFetchErrors.value.delete(path);
    }
    if (repoPath.value === path) await refreshAll();
  } finally {
    document.body.style.cursor = "";
  }
}
// Кнопка Fetch и F5 используют remote по умолчанию (upstream → origin → первый).
function handleToolbarFetch() {
  const remote = pickDefaultRemote();
  if (!remote) return;
  return handleFetchRequest(remote);
}
function handleFetchAllRequest(prune: boolean) {
  const path = repoPath.value;
  requestAnimationFrame(() => {
    requestAnimationFrame(async () => {
      if (!path || repoPath.value !== path) return;
      document.body.style.cursor = "wait";
      try {
        if (await fetchAll(prune)) backgroundFetchErrors.value.delete(path);
        if (repoPath.value === path) await refreshAll();
      } finally {
        document.body.style.cursor = "";
      }
    });
  });
}
function handlePushRequest(remote: string, force: boolean) {
  const path = repoPath.value;
  showPushDialog.value = false;
  requestAnimationFrame(() => {
    requestAnimationFrame(async () => {
      if (!path || repoPath.value !== path) return;
      document.body.style.cursor = "wait";
      try {
        await push(remote, force);
        if (repoPath.value === path) await refreshAll();
      } finally {
        document.body.style.cursor = "";
      }
    });
  });
}

const confirmMessage = ref("");

// --- Template ref for RepositoriesPanel ---
const repositoriesPanelRef = ref<InstanceType<typeof RepositoriesPanel> | null>(null);
const branchPanelRef = ref<InstanceType<typeof BranchPanel> | null>(null);
const conflictToastRef = ref<InstanceType<typeof ConflictToast> | null>(null);
const conflictedFiles = computed(() => files.value.filter(file => file.state === "conflicted").map(file => file.path));
const hasConflict = computed(() => !!repoPath.value && (repoState.value !== "clean" || conflictedFiles.value.length > 0));
const conflictDismissed = ref(false);
watch([repoPath, repoState, hasConflict], () => { conflictDismissed.value = false; });

// Появление/смена состояния конфликта дублируется в Git output (как и все уведомления).
const conflictLogLabels: Record<string, () => string> = {
  merging: () => i18n.value.conflict.merging,
  rebasing: () => i18n.value.conflict.rebasing,
  "cherry-picking": () => i18n.value.conflict.cherryPicking,
  reverting: () => i18n.value.conflict.reverting,
};
watch([repoPath, repoState, () => conflictedFiles.value.length], ([path, state, count], [prevPath, prevState, prevCount]) => {
  if (!hasConflict.value || path !== prevPath) return; // переключение репозитория — не новое событие
  // Логируем смену операции и переходы «есть конфликты» ↔ «всё разрешено», а не каждый файл.
  if (state === prevState && (count > 0) === (prevCount > 0)) return;
  const label = (conflictLogLabels[state] ?? (() => i18n.value.conflict.unmerged))();
  logNotice(label, [count ? `${i18n.value.conflict.files}: ${count}` : i18n.value.conflict.noConflicts], count > 0);
});

function handleAddRepository() {
  repositoriesPanelRef.value?.triggerAddRepository();
}

function handleAddGroup() {
  repositoriesPanelRef.value?.triggerAddGroup();
}

function handleCloneRepository() {
  repositoriesPanelRef.value?.triggerCloneRepository();
}

// --- Modal registry + open-order stack: Esc closes the topmost (last opened) ---
const modalRegistry: { key: string; isOpen: () => boolean; close: () => void }[] = [
  { key: "integration", isOpen: () => !!branchPanelRef.value?.integrationOpen, close: () => branchPanelRef.value?.closeIntegration() },
  { key: "conflictEditor", isOpen: () => !!conflictToastRef.value?.editorOpen, close: () => conflictToastRef.value?.closeEditor() },
  { key: "commit", isOpen: () => showCommitDialog.value, close: () => { showCommitDialog.value = false; refreshAll(); } },
  { key: "stashSave", isOpen: () => showStashSaveDialog.value, close: () => { showStashSaveDialog.value = false; } },
  { key: "recovery", isOpen: () => showRecoveryDialog.value, close: () => { showRecoveryDialog.value = false; } },
  { key: "push", isOpen: () => showPushDialog.value, close: () => { showPushDialog.value = false; } },
  { key: "pull", isOpen: () => showPullDialog.value, close: () => { showPullDialog.value = false; } },
  { key: "checkout", isOpen: () => showCheckoutDialog.value, close: () => { showCheckoutDialog.value = false; } },
  { key: "checkoutRemote", isOpen: () => !!checkoutRemoteTarget.value, close: () => { checkoutRemoteTarget.value = null; } },
  { key: "confirm", isOpen: () => showConfirmDialog.value, close: () => { showConfirmDialog.value = false; } },
  { key: "discard", isOpen: () => showDiscardDialog.value, close: () => { showDiscardDialog.value = false; refreshAll(); } },
  { key: "settings", isOpen: () => showSettingsDialog.value, close: () => { showSettingsDialog.value = false; } },
  { key: "stats", isOpen: () => showStatsDialog.value, close: () => { showStatsDialog.value = false; } },
  { key: "addTag", isOpen: () => showAddTagDialog.value, close: () => { showAddTagDialog.value = false; addTagTarget.value = null; } },
  { key: "squash", isOpen: () => !!squashPayload.value, close: () => { squashPayload.value = null; } },
  { key: "reword", isOpen: () => !!rewordPayload.value, close: () => { rewordPayload.value = null; } },
  { key: "fileCompare", isOpen: () => !!compareTarget.value, close: () => { closeFileCompare(); } },
  { key: "fileHistory", isOpen: () => fileHistoryOpen.value, close: () => { closeFileHistory(); } },
  { key: "blame", isOpen: () => blameOpen.value, close: () => { closeBlame(); } },
  { key: "sqlSettings", isOpen: () => !!sqlSettings.value, close: () => { if (!sqlModalBusy.value) sqlSettings.value = null; } },
  { key: "sqlRemoving", isOpen: () => !!sqlRemoving.value, close: () => { if (!sqlModalBusy.value) sqlRemoving.value = null; } },
  { key: "mail", isOpen: () => !!mailWorkspace.value?.hasOverlay, close: () => mailWorkspace.value?.closeTop() },
  { key: "mailAccounts", isOpen: () => !!mailToolbar.value?.accountMenuOpen, close: () => mailToolbar.value?.closeMenu() },
  { key: "mailWizard", isOpen: () => mailWizard.value, close: () => { if (!mailWizardDialog.value?.saving) mailWizard.value = false; } },
  { key: "mailSettings", isOpen: () => !!mailSettings.value, close: () => accountDialog.value?.closeTop() },
];

// Уведомления — немодальные тосты в правом нижнем углу; показываются одновременно.
const showConflictToast = computed(() => hasConflict.value && !conflictDismissed.value);
const showSyncToast = computed(() => !!situation.value && !hasConflict.value && !pullInFlight.value);

const modalOpenOrder = ref<string[]>([]);
watch(
  () => modalRegistry.map((m) => m.isOpen()),
  (states) => {
    modalRegistry.forEach((m, i) => {
      const idx = modalOpenOrder.value.indexOf(m.key);
      if (states[i] && idx === -1) modalOpenOrder.value.push(m.key);
      else if (!states[i] && idx !== -1) modalOpenOrder.value.splice(idx, 1);
    });
  },
);

// Закрывает верхнюю (последнюю открытую) модалку. Возвращает true, если что-то закрыли.
// Используется и Esc, и перехватом закрытия окна (Alt+F4 / крестик).
function closeTopModal(): boolean {
  // Compute open modals directly — never rely on the tracked stack for the bail-out,
  // otherwise a stale stack would skip the close and let every dialog close at once.
  const open = modalRegistry.filter((m) => m.isOpen());
  if (open.length === 0) return false;
  // Topmost = most recently opened (tracked order); fall back to last open in registry.
  let top = open[open.length - 1];
  for (let i = modalOpenOrder.value.length - 1; i >= 0; i--) {
    const found = open.find((m) => m.key === modalOpenOrder.value[i]);
    if (found) { top = found; break; }
  }
  top.close();
  return true;
}

// Перехватываем F5 до меню и диалогов, чтобы WebView не перезагрузил приложение.
function onKeydownCapture(e: KeyboardEvent) {
  if (e.key === "F5" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.defaultPrevented) {
    e.preventDefault();
    if (e.repeat || e.isComposing || authPrompt.value || modalRegistry.some(m => m.isOpen())
        || document.querySelector(".modal-overlay, .fc-overlay, .fx-pal-wrap, .ctx-menu, .toolbar .dropdown-menu")) return;
    if (mailActive.value) void syncSelection();
    else if (!activeSql.value && repoPath.value && !remoteBusy.value) void handleToolbarFetch();
    return;
  }
  if (e.key !== "Escape" || authPrompt.value || !closeTopModal()) return;
  // Swallow the event so no other (per-dialog / window) handler closes a second window.
  e.preventDefault();
  e.stopImmediatePropagation();
}

function onKeydown(e: KeyboardEvent) {
  if (mailDialogOpen.value || sqlSettings.value || sqlRemoving.value) return;
  const palette = layout.value === "focus" || layout.value === "gitcomet";
  if ((e.ctrlKey || e.metaKey || e.altKey) && !e.shiftKey && e.code === "KeyP"
      && (!palette || e.altKey)) {
    e.preventDefault();
    showSettingsDialog.value = !showSettingsDialog.value;
    return;
  }
  if (sourceWorkspace.value) return;
  if (e.key === "Escape" && previewStash.value && !authPrompt.value) {
    previewStash.value = null;
    return;
  }
  if (e.altKey && e.key === "PageDown") {
    e.preventDefault();
    if (repoPath.value) openPullDialog();
  }
  if (e.altKey && e.key === "PageUp") {
    e.preventDefault();
    if (repoPath.value) handlePushRequest("origin", false);
  }
  if (e.key === "F7" && !e.shiftKey) {
    e.preventDefault();
    if (repoPath.value) branchPanelRef.value?.openCreateBranch(null);
  }
  if (e.key === "F7" && e.shiftKey) {
    e.preventDefault();
    if (repoPath.value) openAddTag(null);
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "t" || e.key === "T" || e.code === "KeyT")) {
    e.preventDefault();
    if (canStageGlobal.value && selectedFile.value && !indexBusy.value &&
        (!showStagingPanel.value || (diffContext.value === "unstaged" && selectedFileStatus.value?.state !== "conflicted"))) {
      void stageFiles([selectedFile.value]).catch(error => logError(String(error)));
    }
  }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "t" || e.key === "T" || e.code === "KeyT")) {
    e.preventDefault();
    if (canUnstageGlobal.value && selectedFile.value && !indexBusy.value &&
        (!showStagingPanel.value || diffContext.value === "staged")) {
      void unstageFiles([selectedFile.value]).catch(error => logError(String(error)));
    }
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "k" || e.key === "K" || e.code === "KeyK")) {
    e.preventDefault();
    openCommit();
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "g" || e.key === "G" || e.code === "KeyG")) {
    e.preventDefault();
    if (repoPath.value) branchPanelRef.value?.triggerCheckoutRemote();
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "m" || e.key === "M" || e.code === "KeyM")) {
    e.preventDefault();
    if (repoPath.value) branchPanelRef.value?.triggerMerge();
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "d" || e.key === "D" || e.code === "KeyD")) {
    e.preventDefault();
    if (repoPath.value) branchPanelRef.value?.triggerRebase();
  }
  if ((e.altKey || e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyO") {
    e.preventDefault();
    toggleLog();
  }
}

async function pollTick() {
  const path = repoPath.value;
  if (path && !restoringRepo.value) {
    const canSwitch = captureIdleSelection();
    try {
      const options = { silent: true };
      const [filesChanged, graphChanged] = await Promise.all([
        refreshFiles(options), refreshLog(options, 0, null, Math.floor(viewport.scrollTop / GRAPH_ROW_HEIGHT)),
      ]);
      if (repoPath.value !== path || restoringRepo.value || graphChanged === undefined) return;
      await refreshBranches(options, filesChanged === undefined ? undefined : files.value.length > 0, { graphChanged });
      return filesChanged || graphChanged;
    } catch {
      await repositoriesPanelRef.value?.recoverWorktreeSource(path, canSwitch);
    }
  }
}

function onContextMenu(e: MouseEvent) {
  e.preventDefault();
}

let poll: ReturnType<typeof createRepoPoll>;
const unlisten: (() => void)[] = [];

async function prepareExit() {
  persistActiveView();
  await Promise.all([flushSettings(), clearMailBadge()]);
}

onMounted(async () => {
  getCurrentWindow().setTitle(`GitStream v${__APP_VERSION__}`);
  window.addEventListener("keydown", onKeydownCapture, true);
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("pagehide", persistActiveView);
  void restoreLastRepo(async (path, parent) => {
    await repositoriesPanelRef.value?.recoverWorktreeSource(path, undefined, parent);
  }).then(async () => {
    if (!repoPath.value && captureIdleSelection()()) {
      for (const tab of tabs.value) {
        if (await activateTab(tab) || repoPath.value || openingTab.value || mailActive.value) break;
      }
    }
    void repositoriesPanelRef.value?.refreshRepoNodes();
  });
  void startMail();
  poll = createRepoPoll(pollTick);
  for (const event of ["focus", "pointerdown", "keydown", "wheel"]) {
    window.addEventListener(event, poll.activity, { passive: true });
    unlisten.push(() => window.removeEventListener(event, poll.activity));
  }
  unlisten.push(startUpdateChecks());
  const main = getCurrentWindow();
  unlisten.push(await listen<boolean>("tray-hidden", ({ payload }) => {
    inTray.value = payload;
    if (payload) poll.pause();
    else poll.resume();
  }));
  unlisten.push(await listen("tray-fetch", () => void syncAll()));
  unlisten.push(await listen("tray-quit", async () => {
    if (!await closeComposer()) {
      await invoke("show_main_window");
      return;
    }
    await prepareExit();
    await main.destroy();
  }));
  unlisten.push(await main.onCloseRequested(event => handleWindowClose(
    event, closeTopModal(), closeToTray.value, () => invoke<boolean>("hide_to_tray"), prepareExit,
  )));
  // Изменение языка и первая загрузка ящиков могут совпасть с созданием значка.
  let updating = Promise.resolve();
  unlisten.push(watch([i18n, trayBadge, () => accounts.value.length > 0], ([t, badge, hasMail]) => {
    const menu = { ...t.tray, fetch: t.mail.fetchTitle, hasMail };
    updating = updating.then(() => invoke<void>("update_tray", { menu, ...badge }))
      .catch(error => console.warn("Tray unavailable", error));
  }, { immediate: true }));
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKeydownCapture, true);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("contextmenu", onContextMenu);
  window.removeEventListener("pagehide", persistActiveView);
  clearTimeout(viewSaveTimer);
  detachRepoLeaving();
  detachRepoOpened();
  poll?.pause();
  unlisten.forEach(stop => stop());
});

// --- Раскладка панелей ---
// Размеры панелей и ручки resize живут в компонентах раскладок (src/layouts).
const { layout } = useSkin();
const inlineCommit = computed(() => layout.value === "staging" || layout.value === "gitcomet");
const layoutRef = ref<{ revealInspector?: () => void } | null>(null);
const layoutComponent = computed(() => LAYOUTS[layout.value]);

const stagingPanel = ref<InstanceType<typeof StagingPanel> | null>(null);
const showStagingPanel = computed(() => inlineCommit.value
  && !!repoPath.value && (!selectedCommit.value || selectedCommit.value === "__worktree__"));

watch(inlineCommit, enabled => {
  if (enabled && repoPath.value && !sourceWorkspace.value && !previewStash.value) {
    clearSearch();
    selectedCommit.value = "__worktree__";
  }
});

async function openCommit() {
  if (!repoPath.value || mailActive.value) return;
  if (!inlineCommit.value) {
    showCommitDialog.value = true;
    return;
  }
  previewStash.value = null;
  clearSearch();
  selectedCommit.value = "__worktree__";
  layoutRef.value?.revealInspector?.();
  await nextTick();
  stagingPanel.value?.focusMessage();
}

function onPaneCommitted() {
  void refreshAll().catch(error => logError(String(error)));
}

function onLayoutAction(action: LayoutAction) {
  switch (action) {
    case "commit": void openCommit(); break;
    case "commit-dialog": if (repoPath.value && !indexBusy.value) showCommitDialog.value = true; break;
    case "discard": showDiscardDialog.value = true; break;
    case "push": handlePushRequest("origin", false); break;
    case "pull": openPullDialog(); break;
    case "fetch": handleToolbarFetch(); break;
    case "checkout": showCheckoutDialog.value = true; break;
    case "stash": showStashSaveDialog.value = true; break;
    case "create-branch": if (repoPath.value) branchPanelRef.value?.openCreateBranch(null); break;
    case "create-tag": if (repoPath.value) openAddTag(null); break;
    case "settings": showSettingsDialog.value = true; break;
    case "stats": showStatsDialog.value = true; break;
    case "refresh": void refreshAll(); break;
  }
}
</script>

<template>
  <div class="app-layout">
    <!-- Toolbar -->
    <AppToolbar
      :inert="mailDialogOpen || restoringRepo"
      :aria-busy="restoringRepo"
      @commit="openCommit"
      @push="handlePushRequest('origin', false)"
      @pull="openPullDialog()"
      @fetch="handleToolbarFetch"
      @fetch-all="handleFetchAllRequest"
      @checkout="showCheckoutDialog = true"
      @settings="showSettingsDialog = true"
      @stats="showStatsDialog = true"
      @add-repository="handleAddRepository"
      @clone-repository="handleCloneRepository"
      @add-group="handleAddGroup"
      @discard="showDiscardDialog = true"
      @stash="showStashSaveDialog = true"
      @recovery="showRecoveryDialog = !!repoPath"
    >
      <MailToolbar ref="mailToolbar" :can-show-context="!!mailWorkspace?.hasContextRoom" />
    </AppToolbar>

    <RepositoryTabs v-if="tabs.length" :tabs="tabs" :active="sourceWorkspace ? null : repoPath"
      :opening="openingTab" :disabled="mailDialogOpen || indexBusy || remoteBusy"
      @open="activateTab" @close="removeTab" @add="repositoriesPanelRef?.triggerAddRepository()" />

    <!-- Main body: раскладка панелей задаётся скином (src/layouts) -->
    <component
      :is="layoutComponent"
      ref="layoutRef"
      :inert="mailDialogOpen || restoringRepo"
      :aria-busy="restoringRepo"
      @commit="openCommit"
      @discard="showDiscardDialog = true"
      @action="onLayoutAction"
    >
      <template #repos>
        <RepositoriesPanel ref="repositoriesPanelRef" :background-fetch-errors="backgroundFetchErrors" :incoming-commits="incomingCommits" @repo-added="handleRepoAdded" />
      </template>
      <template #update>
        <UpdatePanel :blocked="updateBlocked" @apply="applyUpdate" />
      </template>
      <template #branches>
        <MailFilters v-if="mailActive" />
        <BranchPanel
          v-show="!sourceWorkspace"
          ref="branchPanelRef"
          @checkout-remote="checkoutRemoteTarget = $event"
          @checked-out="onBranchCheckedOut()"
          @branches-changed="refreshAll()"
          @tags-changed="refreshAll()"
          @create-tag="openAddTag(null)"
          @worktree-opened="repositoriesPanelRef?.openWorktree($event)"
          @worktree-removed="repositoriesPanelRef?.unregisterWorktree($event)"
          @stash-preview="showStashPreview"
        />
      </template>
      <template v-if="sourceWorkspace || (previewStash && repoPath)" #workspace>
        <MailWorkspace v-if="mailActive" ref="mailWorkspace" @patched="onMailPatched" />
        <SqlWorkspace v-else-if="activeSql" :key="activeSql.id" :node="activeSql" />
        <StashPreview v-else-if="previewStash && repoPath" v-model:mode="stashPreviewMode" :repo-path="repoPath" :stash="previewStash" :stashes="stashes"
          @select="previewStash = $event" @close="previewStash = null" />
      </template>
      <template #graph>
        <CommitGraph
          ref="graphRef"
          :restoring="restoringRepo"
          @viewport-changed="onGraphViewportChanged"
          @commit="openCommit"
          @discard="showDiscardDialog = true"
          @create-tag="openAddTag($event)"
          @changed="refreshAll()"
          @squash="onSquash($event)"
          @open-worktree="branchPanelRef?.openLinkedBranch($event)"
          @reword="onReword($event)"
        />
      </template>
      <template v-if="showStagingPanel" #staging>
        <StagingPanel ref="stagingPanel" :show-dialog-button="layout === 'gitcomet'"
          @open-dialog="showCommitDialog = true" @committed="onPaneCommitted" />
      </template>
      <template #details>
        <CommitDetails />
      </template>
      <template #files>
        <FileList ref="fileList" :restore-file="restoreFile" @commit="openCommit" @stash-created="refreshAll()" />
      </template>
      <template #diff>
        <SideBySideDiffView />
      </template>
    </component>

    <!-- Status Bar -->
    <MailStatusBar v-if="mailActive" />
    <StatusBar v-show="!sourceWorkspace" :inert="mailDialogOpen">
      <button v-if="hasConflict && conflictDismissed" class="conflict-reopen" @click="conflictDismissed = false">
        {{ i18n.conflict.reopen }}
      </button>
    </StatusBar>

    <!-- Dialogs -->
    <CommitDialog v-if="showCommitDialog" @close="showCommitDialog = false; refreshAll()" />
    <PushDialog v-if="showPushDialog" @close="showPushDialog = false" @push="handlePushRequest" />
    <PullDialog v-if="showPullDialog" :initial-mode="pullInitialMode" :sync-target="pullSyncTarget" @close="showPullDialog = false" @pull="handlePullRequest" @fetch="handleFetchRequest" />
    <CheckoutDialog v-if="showCheckoutDialog" @close="showCheckoutDialog = false" @checked-out="onBranchCheckedOut()" />
    <CheckoutRemoteDialog
      v-if="checkoutRemoteTarget"
      :remote-branch="checkoutRemoteTarget"
      @close="checkoutRemoteTarget = null"
      @checked-out="onBranchCheckedOut()"
    />
    <ConfirmDialog
      v-if="showConfirmDialog"
      :message="confirmMessage"
      @close="showConfirmDialog = false"
    />
    <DiscardDialog v-if="showDiscardDialog" @close="showDiscardDialog = false; refreshAll()" />
    <StashSaveDialog v-if="showStashSaveDialog" @close="showStashSaveDialog = false" @confirm="handleStashSave" />
    <RecoveryDialog v-if="showRecoveryDialog && repoPath" :key="repoPath" :repo-path="repoPath" @close="showRecoveryDialog = false" @changed="onBranchCheckedOut" />
    <SettingsDialog v-if="showSettingsDialog" :update-blocked="updateBlocked" @apply-update="applyUpdate" @close="showSettingsDialog = false" />
    <StatsDialog v-if="showStatsDialog" @close="showStatsDialog = false" />
    <AddTagDialog
      v-if="showAddTagDialog"
      :target="addTagTarget"
      @close="showAddTagDialog = false; addTagTarget = null"
      @confirm="handleCreateTag"
    />
    <SquashDialog
      v-if="squashPayload"
      :oids="squashPayload.oids"
      :commits="squashPayload.commits"
      @confirm="doSquash($event)"
      @close="squashPayload = null"
    />
    <RewordDialog
      v-if="rewordPayload"
      :oid="rewordPayload.oid"
      :message="rewordPayload.message"
      :is-head="rewordPayload.isHead"
      @confirm="doReword($event)"
      @close="rewordPayload = null"
    />
    <FileCompareDialog v-if="compareTarget" />
    <FileHistoryDialog v-if="fileHistoryOpen" />
    <BlameDialog v-if="blameOpen" />
    <CredentialDialog />
    <MailWizard v-if="mailWizard" ref="mailWizardDialog" @close="mailWizard = false" @added="mailWizard = false" />
    <MailAccountDialog v-if="mailSettings" ref="accountDialog" :key="mailSettings.id" :account="mailSettings" @close="settingsAccount = null" />

    <!-- Notifications: stack in the bottom-right corner -->
    <TransitionGroup tag="div" name="toast" class="toast-stack" aria-live="polite">
      <ConflictToast
        v-if="!sourceWorkspace && showConflictToast"
        key="conflict"
        ref="conflictToastRef"
        :conflicted="conflictedFiles"
        @changed="refreshAll()"
        @close="conflictDismissed = true"
      />
      <PullToast v-if="!sourceWorkspace && pullNotice" key="pull" @changed="refreshAll()" />
      <SyncToast v-if="!sourceWorkspace && showSyncToast" key="sync" @changed="refreshAll()" @pull="openPullDialog" />
      <ToastCard
        v-for="toast in toasts"
        :key="toast.id"
        :title="toast.title"
        :kind="toast.kind"
        :timeout="toast.timeout"
        @close="dismissToast(toast.id)"
      >
        <p v-if="toast.text">{{ toast.text }}</p>
        <template v-if="toast.action" #actions>
          <button class="toast-btn" @click="toast.action.run(); dismissToast(toast.id)">{{ toast.action.label }}</button>
        </template>
      </ToastCard>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.conflict-reopen {
  padding: 0 8px;
  height: 100%;
  color: var(--statusbar-fg);
}
.conflict-reopen:hover {
  background: var(--statusbar-hover);
}

.app-layout {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--bg-primary);
}
</style>
