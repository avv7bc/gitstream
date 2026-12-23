<script setup lang="ts">
// Самостоятельное окно почты поверх любой раскладки.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import { showMailToast } from "@/composables/useToast";
import { usePanelResize } from "@/layouts/usePanelResize";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import type { MailMessage } from "@/types/mail";
import type { MailThread } from "@/utils/mailThreads";
import { treeRepos } from "@/utils/mailGit";
import { resizeDirs, useDialogGeometry } from "@/composables/useDialogGeometry";
import { useDraggable } from "@/composables/useDraggable";
import MailToolbar from "./MailToolbar.vue";
import MailFilters from "./MailFilters.vue";
import MailStatusBar from "./MailStatusBar.vue";
import MailComposer from "./MailComposer.vue";
import MailContext from "./MailContext.vue";
import MailFeed from "./MailFeed.vue";
import MailIcon from "./MailIcon.vue";
import MailReader from "./MailReader.vue";

const emit = defineEmits<{ close: []; repo: [m: MailMessage]; patched: [path: string, oid: string] }>();
const mail = useMail();
const { threads, selectedThread, folder, compose, prefs, accounts, accountOf, folderLabel, openThread, archive, trash, toggleStar, toggleUnread, reply, composeNew, moveThread, deleteForever, refreshRepoSlugs, repoFor, fail } = mail;
const { i18n } = useI18n();
const vFocus = { mounted: (e: HTMLElement) => e.focus() };
const t = computed(() => i18n.value.mail);

const { geom, onTitleMouseDown, onResizeStart } = useDialogGeometry("gitstream-mail-geom", {
  minWidth: 620, maxWidth: 1540, maxHeight: 1000, fraction: 0.94,
});
const { dragStyle, onDragStart } = useDraggable();
const root = ref<HTMLElement | null>(null);
const single = computed(() => geom.value.w < 740);
const showFilters = ref<boolean | null>(null);
const filtersVisible = computed(() => showFilters.value ?? geom.value.w >= 940);
const hasContextRoom = computed(() => geom.value.w >= (filtersVisible.value ? 1180 : 990));

const sizes = usePanelResize("gitstream-layout-mail", {
  feed: { initial: 372, min: 260, axis: "x" },
  context: { initial: 250, min: 200, axis: "x", invert: true },
});
const feedRef = ref<InstanceType<typeof MailFeed> | null>(null);
const readerRef = ref<InstanceType<typeof MailReader> | null>(null);

// --- меню
interface Item { label: string; run: () => void; danger?: boolean; kbd?: string }
const menu = ref<{ x: number; y: number; items: (Item | null)[] } | null>(null);
function show(e: MouseEvent, items: (Item | null)[]) {
  const el = e.type === "click" ? (e.currentTarget as HTMLElement | null)?.getBoundingClientRect() : null;
  const h = items.length * 28 + 12;
  menu.value = { x: Math.min(el?.left ?? e.clientX, innerWidth - 250), y: Math.max(4, Math.min(el ? el.bottom + 4 : e.clientY, innerHeight - h)), items };
}
function letterItems(m: MailMessage, th: MailThread): (Item | null)[] {
  return [
    { label: t.value.reply, kbd: "R", run: () => void reply(m, "reply") },
    { label: t.value.replyAll, kbd: "A", run: () => void reply(m, "all") },
    { label: t.value.forward, kbd: "F", run: () => void reply(m, "forward") },
    null,
    { label: th.starred ? t.value.unstar : t.value.star, kbd: "S", run: () => void toggleStar(th) },
    { label: t.value.readUnread, kbd: "U", run: () => void toggleUnread(th) },
    ...(folder.value === "inbox" ? [{ label: t.value.toArchive, kbd: "E", run: () => void archive(th) }, { label: t.value.toSpam, run: () => void moveThread(th, "spam", t.value.moved) }] : []),
    ...(m.git && repoFor(m.git) ? [null, { label: t.value.openInRepo, kbd: "G", run: () => emit("repo", m) }] : []),
    null,
    folder.value === "trash" ? { label: t.value.deleteForever, danger: true, run: () => { removing.value = th; } } : { label: t.value.toTrash, kbd: "Del", danger: true, run: () => void trash(th) },
  ];
}
const threadMenu = (e: MouseEvent, th: MailThread) => show(e, letterItems([...th.messages].reverse().find((m) => m.role !== "drafts") ?? th.last, th));
const letterMenu = (e: MouseEvent, m: MailMessage) => { if (selectedThread.value) show(e, letterItems(m, selectedThread.value)); };
const moveMenu = (e: MouseEvent, th: MailThread) => {
  const here = new Set(th.scope.map((m) => m.folder));
  show(e, (accountOf(th.account)?.folders ?? []).filter((f) => !["sent", "drafts"].includes(f.role) && !here.has(f.path)).map((f) => ({ label: folderLabel(f), run: () => void moveThread(th, f.path, t.value.moved) })));
};
const removing = ref<MailThread | null>(null);

// --- патч из письма
const patch = ref<{ m: MailMessage; index: number | null; path: string } | null>(null);
const patchBusy = ref(false);
const repos = ref<{ name: string; path: string }[]>([]);
function openPatch(m: MailMessage, index: number | null) {
  repos.value = treeRepos(localStorage.getItem("gitstream:repo-tree"));
  if (!repos.value.length) { showMailToast({ title: t.value.noRepos, kind: "warning" }); return; }
  const last = localStorage.getItem("gitstream:last-repo-path") ?? "";
  patch.value = { m, index, path: repoFor(m.git) ?? (repos.value.some((r) => r.path === last) ? last : repos.value[0].path) };
}
async function applyPatch() {
  const p = patch.value;
  if (!p || patchBusy.value) return;
  patchBusy.value = true;
  try {
    const oid = await invoke<string>("mail_apply_patch", { account: p.m.account, folder: p.m.folder, uid: p.m.uid, index: p.index, repoPath: p.path });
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
const closeComposer = () => window.dispatchEvent(new Event("gitstream:mail-compose-close"));

function closeTop() {
  if (menu.value) menu.value = null;
  else if (removing.value) removing.value = null;
  else if (patch.value) { if (!patchBusy.value) patch.value = null; }
  else if (compose.value) closeComposer();
  else if (feedRef.value?.clearSearchFocus()) return;
  else emit("close");
}
defineExpose({ closeTop });

// --- клавиши: по коду, чтобы работали и в русской раскладке
function step(d: number) {
  const l = threads.value;
  if (!l.length) return;
  const i = l.findIndex((x) => x.key === selectedThread.value?.key);
  openThread(l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + d))]);
}
function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement;
  if (e.defaultPrevented || menu.value || removing.value || patch.value || compose.value?.place === "panel"
      || mail.wizardOpen.value || mail.settingsAccount.value || document.querySelector(".modal-overlay:not(.mail-window-overlay)")) return;
  if (e.ctrlKey || e.metaKey || e.altKey || el.closest?.("input, textarea, select, [contenteditable=true]")) return;
  const th = selectedThread.value;
  const letter = readerRef.value?.replyTo;
  const keys: Record<string, (() => void) | undefined> = {
    KeyJ: () => step(1), ArrowDown: () => step(1), KeyK: () => step(-1), ArrowUp: () => step(-1),
    KeyC: () => composeNew(), Slash: () => feedRef.value?.focusSearch(),
  };
  if (th) {
    Object.assign(keys, {
      KeyR: letter && (() => void reply(letter, "reply")), KeyA: letter && (() => void reply(letter, "all")), KeyF: letter && (() => void reply(letter, "forward")),
      KeyE: folder.value === "archive" ? undefined : () => void archive(th), KeyS: () => void toggleStar(th), KeyU: () => void toggleUnread(th),
      Delete: folder.value === "trash" ? () => { removing.value = th; } : () => void trash(th),
      KeyG: () => { const m = [...th.messages].reverse().find((x) => x.git && repoFor(x.git)); if (m) emit("repo", m); },
    });
  }
  const run = keys[e.code];
  if (run) { e.preventDefault(); run(); }
}
onMounted(() => {
  if (!compose.value) root.value?.focus();
  window.addEventListener("keydown", onKey);
  void refreshRepoSlugs(treeRepos(localStorage.getItem("gitstream:repo-tree")).map((r) => r.path));
});
onUnmounted(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <div class="modal-overlay mail-window-overlay" @mousedown.self="closeTop"
    :inert="!!(menu || removing || patch || compose?.place === 'panel' || mail.wizardOpen.value || mail.settingsAccount.value)">
    <section ref="root" class="modal-dialog mail-window" role="dialog" aria-modal="true" :aria-label="t.title" tabindex="-1"
      :style="{ left: geom.x + 'px', top: geom.y + 'px', width: geom.w + 'px', height: geom.h + 'px' }">
      <div v-for="dir in resizeDirs" :key="dir" class="dialog-resize" :class="'rh-' + dir" @mousedown="onResizeStart($event, dir)" />
      <MailToolbar :filters="filtersVisible" :can-show-context="hasContextRoom" :single="single" @mousedown="onTitleMouseDown"
        @filters="showFilters = !filtersVisible" @close="closeTop" />
      <div class="mail-workspace" :class="{ single, reading: !!selectedThread }">
        <MailFilters v-if="filtersVisible" />
        <MailFeed ref="feedRef" :style="{ width: sizes.px('feed') }" @menu="threadMenu" />
        <div class="resize-handle-v" @mousedown="sizes.start($event, 'feed')" />
        <MailReader ref="readerRef" @letter-menu="letterMenu" @move-menu="moveMenu" @patch="openPatch" @repo="emit('repo', $event)" @remove="removing = $event" />
        <template v-if="hasContextRoom && prefs.context && accounts.length">
          <div class="resize-handle-v" @mousedown="sizes.start($event, 'context')" />
          <MailContext :style="{ width: sizes.px('context') }" @repo="emit('repo', $event)" />
        </template>
      </div>
      <MailStatusBar />
    </section>
  </div>

  <Teleport to="body">
    <div v-if="compose?.place === 'panel'" class="modal-overlay" @mousedown.self="closeComposer">
      <section class="modal-dialog mail-sheet" role="dialog" aria-modal="true" :style="dragStyle" :aria-label="t.newLetter">
        <div class="dialog-header mail-sheet-head" @mousedown="onDragStart"><MailIcon name="pen" /><b class="mail-grow">{{ t.newLetter }}</b><button class="mail-btn ghost icon small" :title="`${t.closeSaves} (Esc)`" :aria-label="t.close" @click="closeComposer"><MailIcon name="x" /></button></div>
        <MailComposer :key="compose.id" :draft="compose" />
      </section>
    </div>
    <template v-if="menu">
      <div class="mail-menu-back" @mousedown="menu = null" @contextmenu.prevent="menu = null" />
      <div class="mail-menu" role="menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }">
        <template v-for="(x, i) in menu.items" :key="i"><hr v-if="!x"><button v-else role="menuitem" :class="{ danger: x.danger }" @click="menu = null; x.run()">{{ x.label }}<kbd v-if="x.kbd">{{ x.kbd }}</kbd></button></template>
      </div>
    </template>
    <ConfirmDialog v-if="removing" :message="t.deleteForeverConfirm" :confirm-label="t.deleteForever" :cancel-label="t.cancel" :subtitle="removing.last.subject" danger @close="removing = null" @confirm="deleteForever(removing!); removing = null" />
    <div v-if="patch" class="modal-overlay" @click.self="patch = null" @keydown.esc="patch = null">
      <form class="modal-dialog mail-patch" role="dialog" :aria-label="t.applyPatchTitle" @submit.prevent="applyPatch">
        <div class="dialog-header"><h3>{{ t.applyPatchTitle }}</h3></div>
        <div class="dialog-body">
          <div class="form-group"><label class="form-label" for="mail-patch-repo">{{ t.applyPatchRepo }}</label><select id="mail-patch-repo" v-model="patch.path" v-focus class="form-select"><option v-for="r in repos" :key="r.path" :value="r.path">{{ r.name }}</option></select></div>
          <p class="mail-dim">{{ t.applyPatchText }}</p>
        </div>
        <div class="dialog-footer"><button type="button" class="btn btn-secondary" @click="patch = null">{{ t.cancel }}</button><button type="submit" class="btn btn-primary" :disabled="patchBusy">{{ t.applyPatch }}</button></div>
      </form>
    </div>
  </Teleport>
</template>
