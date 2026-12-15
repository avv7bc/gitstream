<script setup lang="ts">
// Дорожки коммита скина Workbench: «Изменено» → «Подготовлено» → «Коммит».
//
// Файлы рабочей копии — карточки. Перенос между дорожками — реальные
// stage/unstage из useFiles: HTML5 drag-and-drop, кнопка-стрелка на карточке,
// клавиши ←/→ на сфокусированной карточке, «Stage всё» / «Unstage всё».
// Клик по карточке выбирает файл так же, как FileList (общие selectedFile /
// selectedPaths + diffFile), поэтому diff внизу и горячие клавиши App
// (Ctrl+T, Shift+Ctrl+T, Ctrl+K) работают как обычно.
// Дорожка «Коммит» коммитит индекс через useCommit — как CommitDialog, но без
// подбора файлов: в коммит идёт ровно то, что лежит в «Подготовлено».
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { useBranches } from "@/composables/useBranches";
import { useFiles } from "@/composables/useFiles";
import { useDiff } from "@/composables/useDiff";
import { useLog } from "@/composables/useLog";
import { useRepo } from "@/composables/useRepo";
import { useCommit } from "@/composables/useCommit";
import { closeLog, logError } from "@/composables/useProgress";
import { showToast } from "@/composables/useToast";
import type { LayoutAction } from "@/layouts";
import type { FileStatus } from "@/types";
import { useWorkbenchI18n } from "./i18n";
import { statKey, useLaneStats, type LaneStatRequest } from "./useLaneStats";
import {
  bindDraftRepo,
  clearDraft,
  draft,
  draftAmend as amend,
  draftDescription as description,
  draftTitle as title,
} from "./draft";

type LaneId = "changes" | "staged";

const emit = defineEmits<{ action: [LayoutAction] }>();

const { t, filesWord } = useWorkbenchI18n();
const { files, selectedFile, selectedPaths, stageFiles, unstageFiles } = useFiles();
const { diffFile, currentDiff, diffContext } = useDiff();
const { selectedCommit, commits } = useLog();
const { repoPath, repoInfo, refreshInfo } = useRepo();
const { branches } = useBranches();

/** Дорожки видны только в режиме рабочей копии (иначе раскладка их прячет). */
const lanesVisible = computed(
  () => !selectedCommit.value || selectedCommit.value === "__worktree__",
);
const { commit: doCommit } = useCommit();

// --- Дорожки ---

const changesList = computed<FileStatus[]>(() =>
  files.value.filter(
    (f) => f.state !== "unchanged" && (f.staged === "unstaged" || f.staged === "partial"),
  ),
);
const stagedList = computed<FileStatus[]>(() =>
  files.value.filter((f) => f.staged === "staged" || f.staged === "partial"),
);

function laneFiles(lane: LaneId): FileStatus[] {
  return lane === "changes" ? changesList.value : stagedList.value;
}

// --- Диффстат ---

const statRequests = computed<LaneStatRequest[]>(() => [
  ...stagedList.value.map((f) => ({ path: f.path, staged: true, state: f.state, stagedState: f.staged })),
  ...changesList.value.map((f) => ({ path: f.path, staged: false, state: f.state, stagedState: f.staged })),
]);
const { stats, invalidate: invalidateStats, observe: observeStat } = useLaneStats(
  repoPath,
  statRequests,
  lanesVisible,
);

// Дифф выбранного файла в нижней панели — бесплатный источник свежих цифр:
// после частичного stage хунка состояние файла не меняется, а цифры — да.
watch(currentDiff, (d) => {
  if (!d || !lanesVisible.value) return;
  const ctx = diffContext.value;
  if (ctx !== "staged" && ctx !== "unstaged") return;
  observeStat(d.path, ctx === "staged", { add: d.insertions, del: d.deletions, binary: d.binary });
});

function statOf(lane: LaneId, path: string) {
  return stats.value[statKey(path, lane === "staged")];
}

/** Пять «кирпичиков» как у GitHub: доля добавленных/удалённых строк. */
function bars(add: number, del: number): ("a" | "d" | "")[] {
  const total = add + del;
  if (total === 0) return ["", "", "", "", ""];
  const n = 5;
  let a = Math.round((add / total) * n);
  if (add > 0 && a === 0) a = 1;
  if (del > 0 && a === n) a = n - 1;
  const out: ("a" | "d" | "")[] = [];
  for (let i = 0; i < n; i++) out.push(i < a ? "a" : "d");
  return out;
}

const stagedTotals = computed(() => {
  let add = 0;
  let del = 0;
  let known = true;
  for (const f of stagedList.value) {
    const s = stats.value[statKey(f.path, true)];
    if (!s) {
      known = false;
      continue;
    }
    add += s.add;
    del += s.del;
  }
  return { add, del, known };
});

// --- Внешний вид карточки ---

const STATE_LETTER: Record<string, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  conflicted: "C",
  untracked: "?",
  unchanged: "·",
};

function fileName(path: string): string {
  return path.split("/").pop() || path;
}
function fileDir(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i + 1);
}
function stateTitle(f: FileStatus): string {
  return t.value.stateLabels[f.state] ?? f.state;
}

// --- Выбор карточек ---

const activeLane = ref<LaneId>("changes");
const laneSel = ref<{ lane: LaneId; paths: string[] }>({ lane: "changes", paths: [] });
const anchor = ref<string | null>(null);

function isSelected(lane: LaneId, path: string): boolean {
  return laneSel.value.lane === lane && laneSel.value.paths.includes(path);
}
function isActive(lane: LaneId, path: string): boolean {
  return activeLane.value === lane && selectedFile.value === path;
}

function setSelection(lane: LaneId, paths: string[]) {
  laneSel.value = { lane, paths };
  // Общее выделение — для диалогов Commit/Discard и меню тулбара.
  selectedPaths.value = [...paths];
}

async function showDiff(lane: LaneId, path: string) {
  activeLane.value = lane;
  selectedFile.value = path;
  closeLog();
  try {
    await diffFile(path, lane === "staged");
  } catch (err) {
    logError(`Diff failed: ${err}`);
  }
}

function onCardClick(lane: LaneId, path: string, e: MouseEvent) {
  const list = laneFiles(lane).map((f) => f.path);
  const sameLane = laneSel.value.lane === lane;
  if (e.shiftKey && anchor.value !== null && sameLane) {
    const a = list.indexOf(anchor.value);
    const b = list.indexOf(path);
    if (a !== -1 && b !== -1) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSelection(lane, list.slice(lo, hi + 1));
    }
  } else if ((e.ctrlKey || e.metaKey) && sameLane) {
    const cur = laneSel.value.paths;
    setSelection(lane, cur.includes(path) ? cur.filter((p) => p !== path) : [...cur, path]);
    anchor.value = path;
  } else {
    setSelection(lane, [path]);
    anchor.value = path;
  }
  void showDiff(lane, path);
}

/** Пути, которые двигаем: всё выделение дорожки, если карточка в нём, иначе она одна. */
function movingPaths(lane: LaneId, path: string): string[] {
  return isSelected(lane, path) && laneSel.value.paths.length > 1 ? [...laneSel.value.paths] : [path];
}

// Выделение не должно ссылаться на исчезнувшие из дорожки файлы.
watch([changesList, stagedList], () => {
  const present = new Set(laneFiles(laneSel.value.lane).map((f) => f.path));
  const kept = laneSel.value.paths.filter((p) => present.has(p));
  if (kept.length !== laneSel.value.paths.length) setSelection(laneSel.value.lane, kept);
});

// Смена выбора в графе (FileList при этом сбрасывает selectedFile и diff).
// При входе в рабочую копию сразу показываем первую карточку, чтобы diff не
// был пустым.
watch(
  selectedCommit,
  async (oid) => {
    laneSel.value = { lane: "changes", paths: [] };
    anchor.value = null;
    if (oid !== "__worktree__") return;
    await nextTick();
    if (selectedFile.value) return;
    const first = changesList.value[0] ?? stagedList.value[0];
    if (!first) return;
    const lane: LaneId = changesList.value[0] ? "changes" : "staged";
    setSelection(lane, [first.path]);
    anchor.value = first.path;
    void showDiff(lane, first.path);
  },
  { flush: "post" },
);

// --- Перенос между дорожками ---

const busy = ref(false);
const arrived = ref<Set<string>>(new Set());

function cardKey(lane: LaneId, path: string): string {
  return `${lane}:${path}`;
}

async function move(from: LaneId, paths: string[], opts: { focus?: boolean } = {}) {
  if (busy.value || paths.length === 0) return;
  const to: LaneId = from === "changes" ? "staged" : "changes";
  busy.value = true;
  const followDiff = selectedFile.value !== null && paths.includes(selectedFile.value);
  const followPath = selectedFile.value;
  try {
    if (from === "changes") await stageFiles(paths);
    else await unstageFiles(paths);
  } catch (err) {
    logError(`${from === "changes" ? "Stage" : "Unstage"} failed: ${err}`);
    return;
  } finally {
    busy.value = false;
    // У частично подготовленных файлов цифры обеих сторон меняются.
    invalidateStats(paths);
  }
  // Карточки «переезжают» — подсветим их на новом месте и перенесём выделение.
  const landed = new Set(laneFiles(to).map((f) => f.path));
  const moved = paths.filter((p) => landed.has(p));
  arrived.value = new Set(moved.map((p) => cardKey(to, p)));
  window.setTimeout(() => (arrived.value = new Set()), 600);
  if (moved.length > 0) {
    setSelection(to, moved);
    anchor.value = moved[moved.length - 1];
  }
  if (followDiff && followPath && landed.has(followPath)) {
    void showDiff(to, followPath);
  }
  if (opts.focus && moved.length > 0) {
    await nextTick();
    focusCard(to, followPath && moved.includes(followPath) ? followPath : moved[0]);
  }
}

function stageAll() {
  void move("changes", changesList.value.map((f) => f.path));
}
function unstageAll() {
  void move("staged", stagedList.value.map((f) => f.path));
}

// --- Drag-and-drop ---

const DND_TYPE = "application/x-gitstream-lane";
const dragFrom = ref<LaneId | null>(null);
const dragKeys = ref<Set<string>>(new Set());
const dropTarget = ref<LaneId | "commit" | null>(null);

function onDragStart(lane: LaneId, path: string, e: DragEvent) {
  const paths = movingPaths(lane, path);
  dragFrom.value = lane;
  dragKeys.value = new Set(paths.map((p) => cardKey(lane, p)));
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(DND_TYPE, JSON.stringify({ from: lane, paths }));
    e.dataTransfer.setData("text/plain", paths.join("\n"));
  }
}
function onDragEnd() {
  dragFrom.value = null;
  dragKeys.value = new Set();
  dropTarget.value = null;
}

/** Куда можно бросить: в соседнюю дорожку; в «Коммит» — из «Изменено» (= stage). */
function accepts(target: LaneId | "commit"): boolean {
  const from = dragFrom.value;
  if (!from) return false;
  if (target === "commit") return from === "changes";
  return target !== from;
}

function onDragOver(target: LaneId | "commit", e: DragEvent) {
  if (!accepts(target)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  dropTarget.value = target;
}
function onDragLeave(target: LaneId | "commit", e: DragEvent) {
  const el = e.currentTarget as HTMLElement | null;
  const rel = e.relatedTarget as Node | null;
  if (el && rel && el.contains(rel)) return;
  if (dropTarget.value === target) dropTarget.value = null;
}
function onDrop(target: LaneId | "commit", e: DragEvent) {
  if (!accepts(target)) return;
  e.preventDefault();
  let payload: { from: LaneId; paths: string[] } | null = null;
  try {
    const raw = e.dataTransfer?.getData(DND_TYPE);
    if (raw) payload = JSON.parse(raw) as { from: LaneId; paths: string[] };
  } catch {
    payload = null;
  }
  onDragEnd();
  if (payload && Array.isArray(payload.paths)) void move(payload.from, payload.paths);
}

// --- Клавиатура ---

const rootEl = ref<HTMLElement | null>(null);

function focusCard(lane: LaneId, path: string) {
  const el = rootEl.value?.querySelector<HTMLElement>(
    `[data-card="${CSS.escape(cardKey(lane, path))}"]`,
  );
  el?.focus();
}

function onCardKeydown(lane: LaneId, path: string, e: KeyboardEvent) {
  if (e.altKey) return;
  const list = laneFiles(lane).map((f) => f.path);
  const i = list.indexOf(path);
  switch (e.key) {
    case "ArrowRight":
      if (lane !== "changes" || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      void move("changes", movingPaths(lane, path), { focus: true });
      return;
    case "ArrowLeft":
      if (lane !== "staged" || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      void move("staged", movingPaths(lane, path), { focus: true });
      return;
    case "ArrowDown":
    case "ArrowUp": {
      e.preventDefault();
      const j = e.key === "ArrowDown" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
      const next = list[j];
      if (!next) return;
      if (e.shiftKey && anchor.value !== null && laneSel.value.lane === lane) {
        const a = list.indexOf(anchor.value);
        const [lo, hi] = a < j ? [a, j] : [j, a];
        setSelection(lane, list.slice(lo, hi + 1));
      } else {
        setSelection(lane, [next]);
        anchor.value = next;
      }
      focusCard(lane, next);
      void showDiff(lane, next);
      return;
    }
    case "Enter":
    case " ":
      e.preventDefault();
      setSelection(lane, [path]);
      anchor.value = path;
      void showDiff(lane, path);
      return;
  }
  // Ctrl+A — выделить всю дорожку (e.code: не зависит от раскладки).
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyA") {
    e.preventDefault();
    e.stopPropagation();
    setSelection(lane, list);
    anchor.value = list[list.length - 1] ?? null;
  }
}

// --- Коммит ---

const committing = ref(false);

// Черновик сообщения (модульное состояние ./draft — переживает смену скина)
// живёт, пока открыт тот же репозиторий.
watch(repoPath, (p) => bindDraftRepo(p), { immediate: true });

// HEAD берём из лога (он перечитывается поллингом и после каждой мутации), а
// не из repoInfo: App обновляет repoInfo только при открытии репозитория,
// поэтому после коммита там оставался старый SHA.
const headCommit = computed(() => {
  const list = commits.value;
  return (
    list.find((c) => c.refs.some((r) => r.kind === "current-branch" || r.kind === "head")) ??
    list.find((c) => c.oid === repoInfo.value?.head_oid) ??
    null
  );
});
const headShort = computed(
  () => headCommit.value?.short_oid ?? repoInfo.value?.head_oid?.slice(0, 7) ?? "",
);
const branchName = computed(
  () =>
    branches.value.find((b) => b.is_current && !b.is_remote)?.name ??
    repoInfo.value?.current_branch ??
    "",
);
/** Amend переписывает уже опубликованный HEAD — обычный push будет отклонён. */
const amendPushed = computed(() => amend.value && !!headCommit.value && !headCommit.value.unpushed);

// Amend с пустыми полями подставляет сообщение HEAD — его обычно и правят.
watch(amend, (on) => {
  if (on) {
    if (title.value.trim() || description.value.trim()) return;
    const head = headCommit.value;
    if (!head) return;
    const [first, ...rest] = head.message.split("\n");
    const body = rest.join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
    title.value = first;
    description.value = body;
    draft.amendPrefill = { title: first, description: body };
  } else if (
    draft.amendPrefill &&
    title.value === draft.amendPrefill.title &&
    description.value === draft.amendPrefill.description
  ) {
    title.value = "";
    description.value = "";
    draft.amendPrefill = null;
  }
});

const titleLen = computed(() => title.value.length);
const titleLevel = computed(() =>
  titleLen.value > 72 ? "over" : titleLen.value > 50 ? "warn" : "",
);
const titleLimit = computed(() => (titleLen.value > 50 ? 72 : 50));
const rulerFill = computed(() => `${Math.min(100, (titleLen.value / 72) * 100)}%`);
const RULER_50 = `${(50 / 72) * 100}%`;

const longestBodyLine = computed(() =>
  description.value.split("\n").reduce((m, l) => Math.max(m, l.length), 0),
);

const message = computed(() => {
  const body = description.value.replace(/\s+$/, "");
  return body ? `${title.value.trim()}\n\n${body}` : title.value.trim();
});

const canCommit = computed(
  () =>
    !!repoPath.value &&
    !committing.value &&
    !busy.value &&
    title.value.trim().length > 0 &&
    (stagedList.value.length > 0 || amend.value),
);

const canCommitPush = computed(() => canCommit.value && !amendPushed.value);

async function runCommit(alsoPush: boolean) {
  if (!canCommit.value || (alsoPush && !canCommitPush.value)) return;
  committing.value = true;
  try {
    await doCommit(message.value, amend.value);
    clearDraft();
    showToast({ title: t.value.committed, kind: "success", timeout: 3000 });
    emit("action", "refresh");
    // Новый HEAD: repoInfo (узел репозитория, fallback шапки) и диффстат.
    void refreshInfo().catch(() => undefined);
    invalidateStats();
    if (alsoPush) emit("action", "push");
  } catch (err) {
    // Ошибка уходит в Git output; сообщение остаётся в полях.
    logError(String(err));
  } finally {
    committing.value = false;
  }
}

function onFormKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    void runCommit(e.shiftKey);
  }
}

// --- Запрос коммита (Ctrl+K, Commit в тулбаре, двойной клик по Working Tree) ---

const commitLaneEl = ref<HTMLElement | null>(null);
const titleEl = ref<HTMLInputElement | null>(null);
const flash = ref(false);
let flashTimer: ReturnType<typeof setTimeout> | null = null;

/** Фокус в заголовок дорожки «Коммит»: прокрутить к нему и подсветить. */
function focusCommit() {
  const lane = commitLaneEl.value;
  const input = titleEl.value;
  if (!lane || !input) return;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  lane.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduce ? "auto" : "smooth" });
  input.focus({ preventScroll: true });
  input.scrollIntoView({ block: "nearest" });
  const end = input.value.length;
  input.setSelectionRange(end, end);
  flash.value = false;
  if (flashTimer) clearTimeout(flashTimer);
  void nextTick(() => {
    flash.value = true;
    flashTimer = setTimeout(() => (flash.value = false), 900);
  });
}

onUnmounted(() => {
  if (flashTimer) clearTimeout(flashTimer);
});

defineExpose({ focusCommit });
</script>

<template>
  <section ref="rootEl" class="wb-lanes" :aria-label="t.lanesAria" :aria-busy="busy || committing">
    <!-- 1. Изменено -->
    <div
      class="wb-lane wb-paper"
      :class="{ 'drop-ok': dropTarget === 'changes' }"
      @dragover="onDragOver('changes', $event)"
      @dragleave="onDragLeave('changes', $event)"
      @drop="onDrop('changes', $event)"
    >
      <header class="wb-lane-h">
        <div class="wb-lane-row">
          <span class="wb-step">1</span>
          <h2>{{ t.changes }}</h2>
          <span class="wb-lane-cnt">{{ changesList.length }}</span>
          <div class="wb-lane-tools">
            <button
              type="button"
              class="wb-mini"
              :title="t.stageAll"
              :disabled="busy || changesList.length === 0"
              @click="stageAll"
            >
              <span class="wb-mini-l">{{ t.stageAll }}</span>
              <svg class="wb-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
            </button>
          </div>
        </div>
        <div class="wb-lane-sub">{{ t.changesSub }}</div>
      </header>
      <div class="wb-lane-list" role="listbox" aria-multiselectable="true" :aria-label="t.changes">
        <div
          v-for="f in changesList"
          :key="'c:' + f.path"
          class="wb-card"
          :class="{
            'is-selected': isSelected('changes', f.path),
            'is-active': isActive('changes', f.path),
            dragging: dragKeys.has(cardKey('changes', f.path)),
            arrived: arrived.has(cardKey('changes', f.path)),
            'is-deleted': f.state === 'deleted',
          }"
          role="option"
          tabindex="0"
          draggable="true"
          :aria-selected="isSelected('changes', f.path)"
          :data-card="cardKey('changes', f.path)"
          :title="f.path"
          @click="onCardClick('changes', f.path, $event)"
          @keydown="onCardKeydown('changes', f.path, $event)"
          @dragstart="onDragStart('changes', f.path, $event)"
          @dragend="onDragEnd"
        >
          <span class="wb-st" :class="'wb-st-' + f.state" :title="stateTitle(f)">{{ STATE_LETTER[f.state] ?? "?" }}</span>
          <span class="wb-cname">
            <span class="wb-cname-t">{{ fileName(f.path) }}</span>
            <em v-if="f.staged === 'partial'" class="wb-part" :title="t.partialHint">{{ t.partial }}</em>
          </span>
          <button
            type="button"
            class="wb-cact"
            tabindex="-1"
            :title="t.stageOne"
            :aria-label="t.stageOne"
            :disabled="busy"
            @click.stop="move('changes', movingPaths('changes', f.path))"
          >
            <svg class="wb-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
          </button>
          <span class="wb-cmeta">
          <span class="wb-cdir">{{ fileDir(f.path) || "./" }}</span>
          <span v-if="statOf('changes', f.path)" class="wb-ds">
            <template v-if="statOf('changes', f.path)!.binary"><span class="wb-dn">bin</span></template>
            <template v-else>
              <span class="wb-dn">
                <span class="wb-pa">+{{ statOf("changes", f.path)!.add }}</span>
                <span class="wb-pd">−{{ statOf("changes", f.path)!.del }}</span>
              </span>
              <span class="wb-bars" aria-hidden="true">
                <i v-for="(b, bi) in bars(statOf('changes', f.path)!.add, statOf('changes', f.path)!.del)" :key="bi" :class="b" />
              </span>
            </template>
          </span>
          </span>
        </div>
        <p v-if="changesList.length === 0" class="wb-empty">{{ t.emptyChanges }}</p>
      </div>
    </div>

    <div class="wb-flow" aria-hidden="true">
      <svg class="wb-i" viewBox="0 0 16 16"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
    </div>

    <!-- 2. Подготовлено -->
    <div
      class="wb-lane wb-paper"
      :class="{ 'drop-ok': dropTarget === 'staged' }"
      @dragover="onDragOver('staged', $event)"
      @dragleave="onDragLeave('staged', $event)"
      @drop="onDrop('staged', $event)"
    >
      <header class="wb-lane-h">
        <div class="wb-lane-row">
          <span class="wb-step wb-step-2">2</span>
          <h2>{{ t.staged }}</h2>
          <span class="wb-lane-cnt">{{ stagedList.length }}</span>
          <div class="wb-lane-tools">
            <button
              type="button"
              class="wb-mini"
              :title="t.unstageAll"
              :disabled="busy || stagedList.length === 0"
              @click="unstageAll"
            >
              <svg class="wb-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8H3M7 4L3 8l4 4" /></svg>
              <span class="wb-mini-l">{{ t.unstageAll }}</span>
            </button>
          </div>
        </div>
        <div class="wb-lane-sub">{{ t.stagedSub }}</div>
      </header>
      <div class="wb-lane-list" role="listbox" aria-multiselectable="true" :aria-label="t.staged">
        <div
          v-for="f in stagedList"
          :key="'s:' + f.path"
          class="wb-card"
          :class="{
            'is-selected': isSelected('staged', f.path),
            'is-active': isActive('staged', f.path),
            dragging: dragKeys.has(cardKey('staged', f.path)),
            arrived: arrived.has(cardKey('staged', f.path)),
            'is-deleted': f.state === 'deleted',
          }"
          role="option"
          tabindex="0"
          draggable="true"
          :aria-selected="isSelected('staged', f.path)"
          :data-card="cardKey('staged', f.path)"
          :title="f.path"
          @click="onCardClick('staged', f.path, $event)"
          @keydown="onCardKeydown('staged', f.path, $event)"
          @dragstart="onDragStart('staged', f.path, $event)"
          @dragend="onDragEnd"
        >
          <span class="wb-st" :class="'wb-st-' + f.state" :title="stateTitle(f)">{{ STATE_LETTER[f.state] ?? "?" }}</span>
          <span class="wb-cname">
            <span class="wb-cname-t">{{ fileName(f.path) }}</span>
            <em v-if="f.staged === 'partial'" class="wb-part" :title="t.partialHint">{{ t.partial }}</em>
          </span>
          <button
            type="button"
            class="wb-cact"
            tabindex="-1"
            :title="t.unstageOne"
            :aria-label="t.unstageOne"
            :disabled="busy"
            @click.stop="move('staged', movingPaths('staged', f.path))"
          >
            <svg class="wb-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8H3M7 4L3 8l4 4" /></svg>
          </button>
          <span class="wb-cmeta">
          <span class="wb-cdir">{{ fileDir(f.path) || "./" }}</span>
          <span v-if="statOf('staged', f.path)" class="wb-ds">
            <template v-if="statOf('staged', f.path)!.binary"><span class="wb-dn">bin</span></template>
            <template v-else>
              <span class="wb-dn">
                <span class="wb-pa">+{{ statOf("staged", f.path)!.add }}</span>
                <span class="wb-pd">−{{ statOf("staged", f.path)!.del }}</span>
              </span>
              <span class="wb-bars" aria-hidden="true">
                <i v-for="(b, bi) in bars(statOf('staged', f.path)!.add, statOf('staged', f.path)!.del)" :key="bi" :class="b" />
              </span>
            </template>
          </span>
          </span>
        </div>
        <p v-if="stagedList.length === 0" class="wb-empty">
          {{ dropTarget === "staged" ? t.dropHere : t.emptyStaged }}
        </p>
      </div>
    </div>

    <div class="wb-flow" aria-hidden="true">
      <svg class="wb-i" viewBox="0 0 16 16"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
    </div>

    <!-- 3. Коммит -->
    <div
      ref="commitLaneEl"
      class="wb-lane wb-paper wb-lane-commit"
      :class="{ 'drop-ok': dropTarget === 'commit', 'is-flash': flash }"
      @dragover="onDragOver('commit', $event)"
      @dragleave="onDragLeave('commit', $event)"
      @drop="onDrop('commit', $event)"
    >
      <header class="wb-lane-h">
        <div class="wb-lane-row">
          <span class="wb-step wb-step-3">3</span>
          <h2>{{ t.commit }}</h2>
        </div>
        <div class="wb-lane-sub wb-lane-sub-commit">
          HEAD → <b>{{ branchName || "—" }}</b>
          <template v-if="headShort"> · {{ headShort }}</template>
        </div>
      </header>
      <form class="wb-cform" @submit.prevent="runCommit(false)" @keydown="onFormKeydown">
        <label class="wb-flabel" for="wb-commit-title">
          <span>{{ t.summary }}</span>
          <span class="wb-cnt" :class="titleLevel">{{ titleLen }} / {{ titleLimit }}</span>
        </label>
        <input
          id="wb-commit-title"
          ref="titleEl"
          v-model="title"
          type="text"
          autocomplete="off"
          spellcheck="false"
          :placeholder="t.summaryPlaceholder"
        />
        <div class="wb-ruler" aria-hidden="true">
          <div class="wb-ruler-fill" :class="titleLevel" :style="{ width: rulerFill }" />
          <i :style="{ left: RULER_50 }"><span>50</span></i>
          <i style="left: calc(100% - 1px)"><span>72</span></i>
        </div>

        <label class="wb-flabel" for="wb-commit-desc">
          <span>{{ t.description }}</span>
          <span class="wb-cnt" :class="{ warn: longestBodyLine > 72 }">
            <span class="wb-cnt-l">{{ t.longestLine }}</span> {{ longestBodyLine }} / 72
          </span>
        </label>
        <textarea
          id="wb-commit-desc"
          v-model="description"
          rows="3"
          spellcheck="false"
          :placeholder="t.descriptionPlaceholder"
        />

        <label class="wb-chk">
          <input
            v-model="amend"
            type="checkbox"
            :aria-describedby="amendPushed ? 'wb-amend-warn' : undefined"
          />
          <span>{{ t.amend }}</span>
          <span v-if="headShort" class="wb-muted">{{ t.amendHint }} {{ headShort }}</span>
        </label>
        <p v-if="amendPushed" id="wb-amend-warn" class="wb-warn" role="status">
          <svg class="wb-i" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2.5l6 11H2l6-11zM8 6.5v3.2M8 11.6v.1" />
          </svg>
          <span>{{ t.amendPushedWarn }}</span>
        </p>

        <div class="wb-csum">
          <template v-if="stagedList.length > 0">
            {{ t.willCommit }}
            <b>{{ stagedList.length }} {{ filesWord(stagedList.length) }}</b>
            <template v-if="stagedTotals.known">
              · <span class="wb-pa">+{{ stagedTotals.add }}</span>
              <span class="wb-pd">−{{ stagedTotals.del }}</span>
            </template>
          </template>
          <template v-else>{{ t.nothingStaged }}</template>
        </div>

        <div class="wb-cbtns">
          <button type="submit" class="wb-btn" :disabled="!canCommit" :title="t.commitHint">
            {{ t.commitBtn }}
          </button>
          <button
            type="button"
            class="wb-btn wb-btn-primary"
            :disabled="!canCommitPush"
            :title="amendPushed ? t.amendPushedNoPush : undefined"
            @click="runCommit(true)"
          >
            <svg class="wb-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4" /></svg>
            {{ t.commitPushBtn }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.wb-lanes {
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 22px minmax(0, 1fr) 22px minmax(0, 1.18fr);
}

.wb-i {
  width: 14px;
  height: 14px;
  flex: none;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.wb-flow {
  display: grid;
  place-items: center;
  color: var(--wb-rule-strong, var(--border));
}
.wb-flow .wb-i {
  width: 18px;
  height: 18px;
  stroke-width: 2.2;
}

.wb-lane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  transition: box-shadow 0.15s, border-color 0.15s;
}

.wb-lane {
  container-type: inline-size;
}
.wb-lane-h {
  padding: 9px 10px 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  flex: none;
}
.wb-lane-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}
.wb-lane-h h2 {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 15px/1.2 var(--wb-font-display, var(--font-sans));
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.wb-step {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font: 600 11px var(--font-mono);
  border: 1.5px solid var(--wb-rule-strong, var(--border));
  color: var(--text-muted);
  flex: none;
}
.wb-step-2 {
  border-color: var(--accent);
  color: var(--accent);
}
.wb-step-3 {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--wb-accent-ink, #fff);
}
.wb-lane-cnt {
  font: 500 12px var(--font-mono);
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.wb-lane-sub {
  width: 100%;
  font: 400 11px var(--font-mono);
  color: var(--text-muted);
  padding-left: 28px;
  margin-top: 1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wb-lane-sub b {
  color: var(--text-secondary);
  font-weight: 500;
}
.wb-lane-tools {
  margin-left: auto;
  display: flex;
  gap: 4px;
  flex: none;
}
/* Узкая дорожка: у «Stage всё» остаётся только стрелка (подпись — в title),
   диффстат уходит под папку, у счётчика описания — только цифры. */
@container (max-width: 250px) {
  .wb-cmeta {
    flex-wrap: wrap;
    row-gap: 2px;
  }
  .wb-cdir {
    flex-basis: 100%;
  }
  .wb-ds {
    margin-left: 0;
  }
}
@container (max-width: 270px) {
  .wb-cnt-l {
    display: none;
  }
}
@container (max-width: 250px) {
  .wb-mini-l {
    display: none;
  }
  .wb-mini {
    padding: 0 6px;
  }
}

.wb-mini {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border-subtle);
  background: var(--wb-paper, var(--bg-primary));
  border-radius: 4px;
  font: 500 12px var(--font-sans);
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.wb-mini:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.wb-mini:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.wb-mini .wb-i {
  width: 13px;
  height: 13px;
}

.wb-lane-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--wb-paper-2, var(--bg-secondary));
}
.wb-lane.drop-ok {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--wb-accent-line, var(--accent)), var(--wb-shadow, none);
}
.wb-lane.drop-ok .wb-lane-list,
.wb-lane-commit.drop-ok .wb-cform {
  background: var(--wb-accent-wash, var(--bg-active));
  outline: 2px dashed var(--wb-accent-line, var(--accent));
  outline-offset: -6px;
}

.wb-empty {
  margin: auto;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
  padding: 18px 8px;
  max-width: 30ch;
}

/* Карточка файла */
.wb-card {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto;
  grid-template-rows: auto auto;
  column-gap: 9px;
  row-gap: 3px;
  align-items: center;
  padding: 7px 8px 7px 9px;
  background: var(--wb-paper, var(--bg-primary));
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  box-shadow: var(--wb-shadow-card, none);
  cursor: grab;
  user-select: none;
  flex: none;
}
.wb-card:hover {
  border-color: var(--wb-rule-strong, var(--border));
}
.wb-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.wb-card.is-selected {
  background: var(--wb-accent-wash, var(--bg-active));
  border-color: var(--wb-accent-line, var(--accent));
}
.wb-card.is-active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.wb-card.dragging {
  opacity: 0.4;
}
.wb-card.arrived {
  animation: wb-arrive 0.5s ease-out;
}
@keyframes wb-arrive {
  from {
    background: var(--wb-accent-wash, var(--bg-active));
    transform: translateY(-3px);
  }
  to {
    transform: none;
  }
}

.wb-st {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  font: 600 11px var(--font-mono);
  grid-row: 1 / 3;
  align-self: start;
  background: var(--wb-mod-bg, var(--bg-tertiary));
  color: var(--wb-mod, var(--yellow));
}
.wb-st-added {
  background: var(--wb-add-bg, var(--bg-tertiary));
  color: var(--green);
}
.wb-st-deleted,
.wb-st-conflicted {
  background: var(--wb-del-bg, var(--bg-tertiary));
  color: var(--red);
}
.wb-st-untracked {
  background: var(--wb-unt-bg, var(--bg-tertiary));
  color: var(--wb-unt, var(--text-muted));
}
.wb-st-renamed {
  background: var(--wb-paper-3, var(--bg-tertiary));
  color: var(--teal);
}

.wb-cname {
  display: flex;
  align-items: center;
  min-width: 0;
  font: 600 13px var(--wb-font-display, var(--font-sans));
  color: var(--text-primary);
}
.wb-cname-t {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wb-card.is-deleted .wb-cname-t {
  text-decoration: line-through;
  text-decoration-color: var(--red);
}
.wb-part {
  flex: none;
  font-style: normal;
  font: 500 10.5px var(--font-sans);
  color: var(--accent);
  background: var(--wb-accent-wash, var(--bg-active));
  padding: 0 5px;
  border-radius: 3px;
  margin-left: 6px;
}
.wb-cmeta {
  grid-column: 2 / 4;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.wb-cdir {
  flex: 1;
  font: 400 11px var(--font-mono);
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.wb-cact {
  width: 26px;
  height: 24px;
  border: 1px solid var(--border-subtle);
  background: var(--wb-paper, var(--bg-primary));
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  justify-self: end;
}
.wb-cact:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--wb-accent-ink, #fff);
}
.wb-cact:disabled {
  opacity: 0.45;
}
.wb-ds {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.wb-dn {
  font: 500 11px var(--font-mono);
  font-variant-numeric: tabular-nums;
  display: flex;
  gap: 4px;
  color: var(--text-muted);
}
.wb-pa {
  color: var(--green);
  font-weight: 500;
}
.wb-pd {
  color: var(--red);
  font-weight: 500;
}
.wb-bars {
  display: flex;
  gap: 2px;
}
.wb-bars i {
  width: 6px;
  height: 6px;
  border-radius: 1px;
  background: var(--wb-paper-3, var(--bg-tertiary));
}
.wb-bars i.a {
  background: var(--green);
}
.wb-bars i.d {
  background: var(--red);
}

/* Дорожка «Коммит» */
.wb-cform {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wb-flabel {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font: 500 12px var(--font-sans);
  color: var(--text-secondary);
}
.wb-cnt {
  font: 500 11px var(--font-mono);
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.wb-cnt.warn {
  color: var(--wb-warn, var(--yellow));
}
.wb-cnt.over {
  color: var(--red);
}
.wb-cform input[type="text"],
.wb-cform textarea {
  width: 100%;
  border: 1px solid var(--wb-rule-strong, var(--border));
  border-radius: 4px;
  background: var(--wb-paper, var(--bg-primary));
  padding: 6px 8px;
  font: 13px/1.45 var(--font-mono);
  color: var(--text-primary);
  resize: vertical;
}
.wb-cform input[type="text"]:focus,
.wb-cform textarea:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--wb-accent-wash, transparent);
}
.wb-cform textarea {
  min-height: 52px;
  flex: 0 1 auto;
}
.wb-ruler {
  position: relative;
  height: 16px;
  margin-top: -1px;
  flex: none;
}
.wb-ruler::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 3px;
  height: 3px;
  background: var(--wb-paper-3, var(--bg-tertiary));
  border-radius: 2px;
}
.wb-ruler-fill {
  position: absolute;
  left: 0;
  top: 3px;
  height: 3px;
  border-radius: 2px;
  background: var(--accent);
  transition: width 0.1s;
}
.wb-ruler-fill.warn {
  background: var(--wb-warn, var(--yellow));
}
.wb-ruler-fill.over {
  background: var(--red);
}
.wb-ruler i {
  position: absolute;
  top: 0;
  width: 1px;
  height: 9px;
  background: var(--wb-rule-strong, var(--border));
}
.wb-ruler i span {
  position: absolute;
  top: 8px;
  transform: translateX(-50%);
  font: 500 9.5px var(--font-mono);
  font-style: normal;
  color: var(--text-muted);
}
.wb-ruler i:last-child span {
  transform: translateX(-100%);
}
.wb-chk {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  cursor: pointer;
  color: var(--text-primary);
  min-width: 0;
}
.wb-chk input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  margin: 0;
  padding: 0;
}
.wb-muted {
  color: var(--text-muted);
  font: 11.5px var(--font-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wb-warn {
  margin: -2px 0 0;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--wb-warn, var(--yellow)) 45%, transparent);
  background: var(--wb-warn-bg, transparent);
  color: var(--text-primary);
  font-size: 12px;
  line-height: 1.4;
}
.wb-warn .wb-i {
  margin-top: 1px;
  color: var(--wb-warn, var(--yellow));
}
.wb-lane-commit.is-flash {
  animation: wb-flash 0.9s ease-out;
}
@keyframes wb-flash {
  0%,
  35% {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--wb-accent-line, var(--accent)), var(--wb-shadow, none);
  }
  100% {
    box-shadow: var(--wb-shadow, none);
  }
}
.wb-csum {
  font-size: 12px;
  color: var(--text-muted);
  padding: 6px 8px;
  background: var(--wb-paper-2, var(--bg-secondary));
  border-radius: 4px;
  border: 1px dashed var(--wb-rule-strong, var(--border));
}
.wb-csum .wb-pd {
  margin-left: 4px;
}
.wb-csum b {
  color: var(--text-primary);
  font-weight: 600;
}
.wb-cbtns {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: auto;
  padding-top: 6px;
  /* При низкой дорожке форма прокручивается, а кнопки остаются видны. */
  position: sticky;
  bottom: -12px;
  padding-bottom: 12px;
  margin-bottom: -12px;
  background: var(--wb-paper, var(--bg-primary));
}
.wb-btn {
  flex: 1;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wb-rule-strong, var(--border));
  background: var(--wb-paper, var(--bg-primary));
  color: var(--text-primary);
  border-radius: 5px;
  font: 600 13px var(--wb-font-display, var(--font-sans));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
}
.wb-btn:hover:not(:disabled) {
  border-color: var(--text-secondary);
}
.wb-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.wb-btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--wb-accent-ink, #fff);
}
.wb-btn-primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
.wb-btn:focus-visible,
.wb-mini:focus-visible,
.wb-cact:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Компактные режимы — в конце: container query не добавляет специфичности,
   поэтому должны идти после базовых правил. */
/* Компактно на узком центре (ноутбук, развёрнутая История): уже стрелки
   между дорожками и поля шапок. */
@container wb-top (max-width: 820px) {
  .wb-lanes {
    grid-template-columns: minmax(0, 1fr) 12px minmax(0, 1fr) 12px minmax(0, 1.12fr);
  }
  .wb-flow .wb-i {
    width: 11px;
    height: 11px;
  }
  .wb-lane-h {
    padding: 8px 8px 7px 10px;
  }
  .wb-lane-row {
    gap: 6px;
  }
  .wb-lane-sub {
    padding-left: 26px;
  }
  .wb-lane-list {
    padding: 6px;
  }
  .wb-cform {
    padding: 8px 10px 10px;
  }
}

/* Низкая верхняя зона (окно ~700 px): форма коммита плотнее, чтобы Amend
   и предупреждение не прятались за прилипшими кнопками. */
@container wb-top (max-height: 340px) {
  .wb-cform {
    gap: 4px;
    padding-top: 8px;
  }
  .wb-cform textarea {
    min-height: 34px;
    height: 34px;
  }
  .wb-ruler {
    height: 13px;
  }
  .wb-ruler i span {
    top: 6px;
  }
  .wb-btn {
    height: 28px;
  }
  .wb-cbtns {
    padding-top: 4px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wb-card.arrived,
  .wb-lane-commit.is-flash {
    animation: none;
  }
  .wb-lane-commit.is-flash {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--wb-accent-line, var(--accent));
  }
  .wb-lane,
  .wb-ruler-fill {
    transition: none;
  }
}
</style>
