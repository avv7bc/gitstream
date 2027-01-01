<script setup lang="ts">
// Лента, чтение и контекст занимают рабочую область раскладки.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import { showMailToast } from "@/composables/useToast";
import { usePanelResize } from "@/layouts/usePanelResize";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import type { FileStatus, RepoInfo } from "@/types";
import type { MailMessage } from "@/types/mail";
import type { MailThread } from "@/utils/mailThreads";
import { treeRepos } from "@/utils/mailGit";
import { useDraggable } from "@/composables/useDraggable";
import MailOrganizer from "./MailOrganizer.vue";
import MailPreview from "./MailPreview.vue";
import MailComposer from "./MailComposer.vue";
import MailContext from "./MailContext.vue";
import MailFeed from "./MailFeed.vue";
import MailIcon from "./MailIcon.vue";
import MailReader from "./MailReader.vue";

const emit = defineEmits<{ patched: [path: string, oid: string] }>();
const mail = useMail();
const { organizer, nextSend, seconds, notice, cancelSend, closeComposer, checkedThreads, clearSelection, selectAll, clearing, confirmClear, moveSelection, moveLetter, showTools, threads, selectedThread, folder, compose, prefs, accounts, accountOf, folderLabel, openThread, archive, trash, toggleStar, toggleUnread, reply, composeNew, moveThread, deleteForever, fail } = mail;
const { i18n } = useI18n();
const vFocus = { mounted: (e: HTMLElement) => e.focus() };
const t = computed(() => i18n.value.mail);

const { dragStyle, onDragStart } = useDraggable();
const root = ref<HTMLElement | null>(null);
const width = ref(0);
const single = computed(() => width.value < 720 && accounts.value.length > 0);

const observer = new ResizeObserver(([entry]) => { width.value = entry.contentRect.width; });

const sizes = usePanelResize("gitstream-layout-mail", {
  feed: { initial: 372, min: 260, axis: "x" },
  context: { initial: 250, min: 200, axis: "x", invert: true },
});
const hasContextRoom = computed(() => mail.related.value.length > 0 &&
  width.value >= (sizes.values.feed ?? 372) + (sizes.values.context ?? 250) + 542);
const preview = ref<{ m: MailMessage; index: number | null } | null>(null);
const feedRef = ref<InstanceType<typeof MailFeed> | null>(null);
const readerRef = ref<InstanceType<typeof MailReader> | null>(null);

// --- меню
interface Item { label: string; run: () => void; danger?: boolean; kbd?: string }
const menu = ref<{ x: number; y: number; items: (Item | null)[] } | null>(null);
const menuElement = useMenuPosition(menu);
function show(e: MouseEvent, items: (Item | null)[]) {
  const el = e.type === "click" ? (e.currentTarget as HTMLElement | null)?.getBoundingClientRect() : null;
  menu.value = { x: el?.left ?? e.clientX, y: el ? el.bottom + 4 : e.clientY, items };
}
function letterItems(m: MailMessage, th: MailThread, single = false): (Item | null)[] {
  const count = String(th.scope.length);
  const target = single ? m.role : folder.value;
  const move = (path: string) => single ? moveLetter(th, m, path) : moveThread(th, path);
  return [
    ...(m.role === "drafts"
      ? [{ label: t.value.continueDraft, run: () => void mail.editDraft(m) }]
      : [{ label: t.value.reply, kbd: "R", run: () => void reply(m, "reply") },
         { label: t.value.replyAll, kbd: "A", run: () => void reply(m, "all") }]),
    { label: t.value.forward, kbd: "F", run: () => void reply(m, "forward") },
    null,
    { label: t.value.work.remind, run: () => showTools("reminders", m) },
    ...(m.role === "inbox" ? [{ label: t.value.work.forSender, run: () => showTools("rules", m) }] : []),
    { label: (single ? m.starred : th.starred) ? t.value.unstar : t.value.star, kbd: single ? undefined : "S",
      run: () => single ? void mail.setFlags([m], { starred: !m.starred }) : void toggleStar(th) },
    { label: (single ? m.unread : th.unread) ? t.value.markRead : t.value.markUnread, kbd: single ? undefined : "U",
      run: () => single ? void mail.setFlags([m], { unread: !m.unread }) : void toggleUnread(th) },
    ...(target === "inbox" ? [{ label: t.value.toArchive, kbd: single ? undefined : "E", run: () => void move("archive") }, { label: t.value.toSpam, run: () => void move("spam") }] : []),
    null,
    target === "trash"
      ? { label: single ? t.value.work.onlyDelete : t.value.work.permanent.replace("{n}", count), danger: true, run: () => confirmRemoval([th], single ? m : undefined) }
      : { label: single ? t.value.work.onlyTrash : t.value.work.groupTrash.replace("{n}", count), kbd: single ? undefined : "Del", danger: true, run: () => void move("trash") },
  ];
}
const threadMenu = (e: MouseEvent, th: MailThread) => show(e, letterItems(th.last, th));
const letterMenu = (e: MouseEvent, m: MailMessage) => { if (selectedThread.value) show(e, letterItems(m, selectedThread.value, true)); };
const moveMenu = (e: MouseEvent, th: MailThread) => {
  const here = new Set(th.scope.map((m) => m.folder));
  show(e, (accountOf(th.account)?.folders ?? []).filter((f) => !["sent", "drafts"].includes(f.role) && !here.has(f.path)).map((f) => ({ label: folderLabel(f), run: () => void moveThread(th, f.path) })));
};
const removing = ref<{ count: number; subject: string; run: () => void } | null>(null);
function confirmRemoval(list: MailThread[], letter?: MailMessage) {
  const th = list[0];
  if (!th) return;
  const count = letter ? 1 : list.reduce((n, x) => n + x.scope.length, 0);
  const names = new Set(list.map(x => accountOf(x.account)?.name ?? x.account));
  const what = list.length === 1 ? (letter ?? th.last).subject || t.value.noSubject : t.value.work.selected + " · " + list.length;
  removing.value = { count, subject: [...names, what].join(" · "),
    run: () => {
      if (letter) void moveLetter(th, letter, null);
      else if (list.length === 1) void deleteForever(th);
      else void moveSelection(null, list);
      clearSelection();
      removing.value = null;
    } };
}
const clearLabels = computed(() => {
  const c = clearing.value;
  if (!c) return null;
  const { target, list } = c;
  const found = typeof target === "string" ? undefined : accountOf(target.account)?.folders.find(f => f.path === target.path);
  const name = typeof target === "string" ? (t.value.folders as Record<string, string>)[target] : found ? folderLabel(found) : target.path;
  const permanent = target === "trash";
  return {
    title: t.value.work.clearTitle.replace("{name}", () => name).replace("{n}", String(list.length)),
    message: permanent ? t.value.work.cannotUndo : t.value.work.clearText,
    confirm: permanent ? t.value.deleteForever : t.value.trashHint,
    accounts: [...new Set(list.map(m => accountOf(m.account)?.name ?? m.account))].join(" · "),
  };
});
// Фокус переходит в рабочую область, чтобы сразу действовал Delete.
function selectAllRows() {
  selectAll();
  root.value?.focus({ preventScroll: true });
}
function removeSelected() {
  if (folder.value === "trash") confirmRemoval(checkedThreads.value);
  else {
    root.value?.focus({ preventScroll: true });
    void moveSelection("trash");
  }
}

// --- патч из письма
const patch = ref<{ m: MailMessage; index: number | null; path: string } | null>(null);
const patchBusy = ref(false);
const repoState = ref<{ branch: string; dirty: boolean }>();
const repoError = ref("");
watch(() => patch.value?.path, async (path, _, cleanup) => {
  repoState.value = undefined;
  repoError.value = "";
  if (!path) return;
  let live = true;
  cleanup(() => { live = false; });
  try {
    const [info, changes] = await Promise.all([
      invoke<RepoInfo>("get_repo_info", { repoPath: path }, { silent: true }),
      invoke<FileStatus[]>("get_status", { repoPath: path }, { silent: true }),
    ]);
    if (live) repoState.value = { branch: info.current_branch || info.head_oid.slice(0, 8), dirty: changes.length > 0 };
  } catch (e) {
    if (live) repoError.value = String((e as Error)?.message ?? e);
  }
});
const repos = ref<{ name: string; path: string }[]>([]);
function openPatch(m: MailMessage, index: number | null) {
  repos.value = treeRepos(localStorage.getItem("gitstream:repo-tree"));
  if (!repos.value.length) { showMailToast({ title: t.value.noRepos, kind: "warning" }); return; }
  const last = localStorage.getItem("gitstream:last-repo-path") ?? "";
  patch.value = { m, index, path: repos.value.some((r) => r.path === last) ? last : repos.value[0].path };
}
async function applyPatch() {
  const p = patch.value;
  if (!p || !repoState.value || patchBusy.value) return;
  patchBusy.value = true;
  try {
    const oid = await invoke<string>("mail_apply_patch", { account: p.m.account, folder: p.m.folder, uid: p.m.uid, messageId: p.m.message_id, index: p.index, repoPath: p.path });
    patch.value = null;
    showMailToast({ title: t.value.patchApplied, text: oid.slice(0, 7), kind: "success" });
    emit("patched", p.path, oid);
  } catch (e) {
    patch.value = null;
    fail(t.value.failed.patch, e);
  } finally {
    patchBusy.value = false;
  }
}

// Только всплывающие элементы участвуют в стеке Esc и перехвата закрытия приложения.
const blocking = computed(() => !!(organizer.value || preview.value || menu.value || removing.value || clearing.value || patch.value || compose.value?.place === "panel"));
const hasOverlay = computed(() => blocking.value || !!compose.value);
function closeTop() {
  if (preview.value) preview.value = null;
  else if (organizer.value) organizer.value = null;
  else if (menu.value) menu.value = null;
  else if (removing.value) removing.value = null;
  else if (clearing.value) clearing.value = null;
  else if (patch.value) { if (!patchBusy.value) patch.value = null; }
  else if (compose.value) void closeComposer();
}
defineExpose({ closeTop, blocking, hasOverlay, hasContextRoom });

function openRow(thread: MailThread) {
  // Строка исчезает при удалении, а в узком окне — уже при открытии письма.
  root.value?.focus({ preventScroll: true });
  openThread(thread);
}

// --- клавиши: по коду, чтобы работали и в русской раскладке
function step(d: number) {
  const l = threads.value;
  if (!l.length) return;
  const i = l.findIndex((x) => x.key === selectedThread.value?.key);
  openRow(l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + d))]);
}
function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement;
  if (!mail.mailActive.value || e.defaultPrevented || e.isComposing || blocking.value
      || mail.wizardOpen.value || mail.settingsAccount.value
      || document.querySelector(".modal-overlay, .ctx-menu, .fc-overlay, .mail-toolbar .dropdown-menu")) return;
  if (el.closest?.("input, textarea, select, [contenteditable=true]")) return;
  if (e.ctrlKey || e.metaKey) {
    if (e.code !== "KeyA" || e.shiftKey || e.altKey || !threads.value.length) return;
    e.preventDefault();
    selectAllRows();
    return;
  }
  if (!e.altKey && e.key === "Escape" && checkedThreads.value.length) { clearSelection(); return; }
  if (!e.altKey && e.key === "Escape" && single.value) { mail.selectedKey.value = null; return; }
  if (!accounts.value.length) return;
  if (e.altKey) {
    if (e.shiftKey || compose.value || (e.key !== "PageDown" && e.key !== "PageUp")) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === "PageDown") void mail.syncSelection();
    else composeNew();
    return;
  }
  // Выбор источника оставляет фокус в дереве. До перехода к письму
  // разрешаем навигацию и поиск, но не удаление и другие операции с письмом.
  const actionable = el.closest?.(".mail-item, .mail-reader, .mail-workspace") && !el.closest?.("button, a, .mail-feed-tools, .panel-title-bar, .mail-composer, .mail-context");
  const th = actionable && !checkedThreads.value.length ? selectedThread.value : null;
  const letter = readerRef.value?.replyTo;
  const keys: Record<string, (() => void) | undefined> = {
    KeyJ: () => step(1), ArrowDown: () => step(1), KeyK: () => step(-1), ArrowUp: () => step(-1),
    KeyC: () => composeNew(), Slash: () => {
      if (single.value) mail.selectedKey.value = null;
      void nextTick(() => feedRef.value?.focusSearch());
    },
  };
  if ((actionable || el.closest?.(".mail-pick")) && checkedThreads.value.length) {
    keys.Delete = removeSelected;
    if (folder.value !== "archive" && folder.value !== "drafts") keys.KeyE = () => void moveSelection("archive");
  }
  if (th) {
    Object.assign(keys, {
      KeyR: letter && (() => void (letter.role === "drafts" ? mail.editDraft(letter) : reply(letter, "reply"))),
      KeyA: letter && letter.role !== "drafts" && (() => void reply(letter, "all")), KeyF: letter && (() => void reply(letter, "forward")),
      KeyE: folder.value === "archive" || folder.value === "drafts" ? undefined : () => void archive(th), KeyS: () => void toggleStar(th), KeyU: () => void toggleUnread(th),
      Delete: folder.value === "trash" ? () => confirmRemoval([th]) : () => void trash(th),
    });
  }
  const run = keys[e.code];
  if (run) {
    e.preventDefault();
    if (e.code === "Delete" && e.repeat) return;
    run();
  }
}
onMounted(() => {
  if (root.value) observer.observe(root.value);
  window.addEventListener("keydown", onKey);
});
onUnmounted(() => {
  observer.disconnect();
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <section ref="root" tabindex="-1" class="mail-workspace" :class="{ single, reading: !!selectedThread }" :aria-label="t.title">
    <template v-if="accounts.length">
      <MailFeed ref="feedRef" :style="{ width: sizes.px('feed') }" @open="openRow" @menu="threadMenu" @remove="removeSelected" @select-all="selectAllRows" />
      <div class="resize-handle-v" @mousedown="sizes.start($event, 'feed')" />
    </template>
    <MailReader ref="readerRef" @letter-menu="letterMenu" @move-menu="moveMenu" @patch="openPatch" @remove="confirmRemoval([$event])" @preview="(m, index) => preview = { m, index }" />
    <template v-if="hasContextRoom && prefs.context">
      <div class="resize-handle-v" @mousedown="sizes.start($event, 'context')" />
      <MailContext :style="{ width: sizes.px('context') }" />
    </template>
  </section>

  <Teleport to="body">
    <div v-if="compose?.place === 'panel'" class="modal-overlay" @mousedown.self="closeComposer">
      <section class="modal-dialog mail-sheet" role="dialog" aria-modal="true" :style="dragStyle" :aria-label="t.newLetter">
        <div class="dialog-header" @mousedown="onDragStart">
          <h3>{{ t.newLetter }}</h3>
          <button v-if="nextSend && seconds <= 10" class="toolbar-btn small send-undo" v-tooltip="t.work.pause + ' · ' + nextSend.subject" @mousedown.stop @click="cancelSend(nextSend)">
            <MailIcon name="back" />{{ t.work.cancelSend }} · {{ seconds }}
          </button>
          <span v-else-if="notice === t.work.paused" class="mail-dim mail-ell" role="status">{{ notice }}</span>
          <button class="close-btn" v-tooltip="`${t.closeSaves} (Esc)`" :aria-label="t.close" @mousedown.stop @click="closeComposer"><MailIcon name="x" :size="16" /></button>
        </div>
        <MailComposer :key="compose.id" :draft="compose" />
      </section>
    </div>
    <template v-if="menu">
      <div class="ctx-backdrop" @mousedown="menu = null" @contextmenu.prevent="menu = null" />
      <div ref="menuElement" class="ctx-menu mail-menu" role="menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }">
        <template v-for="(x, i) in menu.items" :key="i">
          <div v-if="!x" class="ctx-separator" role="separator" />
          <button v-else role="menuitem" class="ctx-item ctx-item--keyed" v-tooltip="x.kbd ? x.label + ' (' + x.kbd + ')' : x.label" :class="{ 'ctx-danger': x.danger }" @click="menu = null; x.run()">
            {{ x.label }}<span v-if="x.kbd" class="ctx-hotkey">{{ x.kbd }}</span>
          </button>
        </template>
      </div>
    </template>
    <MailOrganizer v-if="organizer" @close="organizer = null" />
    <ConfirmDialog v-if="removing" :title="t.work.permanent.replace('{n}', String(removing.count))" focus-cancel :message="t.work.cannotUndo" :confirm-label="t.deleteForever" :cancel-label="t.cancel" :subtitle="removing.subject" danger @close="removing = null" @confirm="removing.run()">
      <p class="mail-dim" style="overflow-wrap:anywhere">{{ removing.subject }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-if="clearLabels" :title="clearLabels.title" focus-cancel :message="clearLabels.message" :confirm-label="clearLabels.confirm" :cancel-label="t.cancel" :subtitle="clearLabels.accounts" danger @close="clearing = null" @confirm="confirmClear">
      <p class="mail-dim">{{ t.work.clearScope }}</p>
    </ConfirmDialog>
    <div v-if="patch" class="modal-overlay" :inert="!!preview" @click.self="!patchBusy && (patch = null)">
      <form class="modal-dialog mail-patch" role="dialog" :aria-label="t.applyPatchTitle" @submit.prevent="applyPatch">
        <div class="dialog-header"><h3>{{ t.applyPatchTitle }}</h3></div>
        <div class="dialog-body">
          <div class="form-group"><label class="form-label" for="mail-patch-repo">{{ t.applyPatchRepo }}</label><select id="mail-patch-repo" v-model="patch.path" :disabled="patchBusy" v-focus class="form-select"><option v-for="r in repos" :key="r.path" :value="r.path">{{ r.name }}</option></select></div>
          <p class="mail-mono mail-ell" :title="patch.path">{{ patch.path }}</p>
          <div v-if="repoState" class="mail-line">
            <MailIcon name="branch" /><b class="mail-ell">{{ repoState.branch }}</b>
            <span :class="repoState.dirty ? 'mail-starred' : 'mail-dim'">{{ repoState.dirty ? t.work.dirty : t.work.clean }}</span>
          </div>
          <p v-else-if="repoError" class="mail-err">{{ repoError }}</p>
          <span v-else class="mail-spin" />
          <p class="mail-dim">{{ t.applyPatchText }}</p>
          <button type="button" class="btn btn-secondary" :disabled="patchBusy" v-tooltip="t.work.preview" @click="preview = { m: patch.m, index: patch.index }">{{ t.work.preview }}</button>
        </div>
        <div class="dialog-footer"><button type="button" class="btn btn-secondary" v-tooltip="t.cancel" :disabled="patchBusy" @click="patch = null">{{ t.cancel }}</button><button type="submit" class="btn btn-primary" v-tooltip="t.applyPatchText" :disabled="patchBusy || !repoState">{{ t.applyPatch }}</button></div>
      </form>
    </div>
    <MailPreview v-if="preview" :letter="preview.m" :index="preview.index" @close="preview = null" />
  </Teleport>
</template>

<style scoped src="@/styles/context-menu.css"></style>
