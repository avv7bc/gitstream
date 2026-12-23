<script setup lang="ts">
// Лента, чтение и контекст занимают рабочую область раскладки.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import { showMailToast } from "@/composables/useToast";
import { usePanelResize } from "@/layouts/usePanelResize";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import type { MailMessage } from "@/types/mail";
import type { MailThread } from "@/utils/mailThreads";
import { treeRepos } from "@/utils/mailGit";
import { useDraggable } from "@/composables/useDraggable";
import MailComposer from "./MailComposer.vue";
import MailContext from "./MailContext.vue";
import MailFeed from "./MailFeed.vue";
import MailIcon from "./MailIcon.vue";
import MailReader from "./MailReader.vue";

const emit = defineEmits<{ repo: [m: MailMessage]; patched: [path: string, oid: string] }>();
const mail = useMail();
const { threads, selectedThread, folder, compose, prefs, accounts, accountOf, folderLabel, openThread, archive, trash, toggleStar, toggleUnread, reply, composeNew, moveThread, deleteForever, refreshRepoSlugs, repoFor, fail } = mail;
const { i18n } = useI18n();
const vFocus = { mounted: (e: HTMLElement) => e.focus() };
const t = computed(() => i18n.value.mail);

const { dragStyle, onDragStart } = useDraggable();
const root = ref<HTMLElement | null>(null);
const width = ref(0);
const single = computed(() => width.value < 720 && accounts.value.length > 0);
const hasContextRoom = computed(() => width.value >= 990 && accounts.value.length > 0);
const observer = new ResizeObserver(([entry]) => { width.value = entry.contentRect.width; });

const sizes = usePanelResize("gitstream-layout-mail", {
  feed: { initial: 372, min: 260, axis: "x" },
  context: { initial: 250, min: 200, axis: "x", invert: true },
});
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

// Только всплывающие элементы участвуют в стеке Esc и перехвата закрытия приложения.
const blocking = computed(() => !!(menu.value || removing.value || patch.value || compose.value?.place === "panel"));
const hasOverlay = computed(() => blocking.value || !!compose.value);
function closeTop() {
  if (menu.value) menu.value = null;
  else if (removing.value) removing.value = null;
  else if (patch.value) { if (!patchBusy.value) patch.value = null; }
  else if (compose.value) closeComposer();
}
defineExpose({ closeTop, blocking, hasOverlay, hasContextRoom });

// --- клавиши: по коду, чтобы работали и в русской раскладке
function step(d: number) {
  const l = threads.value;
  if (!l.length) return;
  const i = l.findIndex((x) => x.key === selectedThread.value?.key);
  root.value?.focus({ preventScroll: true });
  openThread(l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + d))]);
}
function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement;
  if (!mail.mailActive.value || e.defaultPrevented || e.isComposing || blocking.value
      || mail.wizardOpen.value || mail.settingsAccount.value
      || document.querySelector(".modal-overlay, .ctx-menu, .fc-overlay, .mail-toolbar .dropdown-menu")) return;
  if (e.ctrlKey || e.metaKey || el.closest?.("input, textarea, select, [contenteditable=true]")) return;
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
  const th = el.closest?.(".repos-panel") ? null : selectedThread.value;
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
  if (root.value) observer.observe(root.value);
  window.addEventListener("keydown", onKey);
  void refreshRepoSlugs(treeRepos(localStorage.getItem("gitstream:repo-tree")).map((r) => r.path));
});
onUnmounted(() => {
  observer.disconnect();
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <section ref="root" tabindex="-1" class="mail-workspace" :class="{ single, reading: !!selectedThread }" :aria-label="t.title">
    <template v-if="accounts.length">
      <MailFeed ref="feedRef" :style="{ width: sizes.px('feed') }" @menu="threadMenu" />
      <div class="resize-handle-v" @mousedown="sizes.start($event, 'feed')" />
    </template>
    <MailReader ref="readerRef" @letter-menu="letterMenu" @move-menu="moveMenu" @patch="openPatch" @repo="emit('repo', $event)" @remove="removing = $event" />
    <template v-if="hasContextRoom && prefs.context">
      <div class="resize-handle-v" @mousedown="sizes.start($event, 'context')" />
      <MailContext :style="{ width: sizes.px('context') }" @repo="emit('repo', $event)" />
    </template>
  </section>

  <Teleport to="body">
    <div v-if="compose?.place === 'panel'" class="modal-overlay" @mousedown.self="closeComposer">
      <section class="modal-dialog mail-sheet" role="dialog" aria-modal="true" :style="dragStyle" :aria-label="t.newLetter">
        <div class="dialog-header" @mousedown="onDragStart"><h3>{{ t.newLetter }}</h3><button class="close-btn" :title="`${t.closeSaves} (Esc)`" :aria-label="t.close" @click="closeComposer"><MailIcon name="x" :size="16" /></button></div>
        <MailComposer :key="compose.id" :draft="compose" />
      </section>
    </div>
    <template v-if="menu">
      <div class="ctx-backdrop" @mousedown="menu = null" @contextmenu.prevent="menu = null" />
      <div ref="menuElement" class="ctx-menu mail-menu" role="menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }">
        <template v-for="(x, i) in menu.items" :key="i">
          <div v-if="!x" class="ctx-separator" role="separator" />
          <button v-else role="menuitem" class="ctx-item ctx-item--keyed" :class="{ 'ctx-danger': x.danger }" @click="menu = null; x.run()">
            {{ x.label }}<span v-if="x.kbd" class="ctx-hotkey">{{ x.kbd }}</span>
          </button>
        </template>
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

<style scoped src="@/styles/context-menu.css"></style>
