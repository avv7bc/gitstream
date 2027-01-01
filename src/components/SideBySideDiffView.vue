<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { useIndexActivity } from "@/composables/useIndexActivity";
import { useDiff } from "@/composables/useDiff";
import { useFiles } from "@/composables/useFiles";
import { useSyncScroll } from "@/composables/useSyncScroll";
import { useSideBySideDiff, type DiffHunkWithWordDiff, type DiffLineWithWordDiff } from "@/composables/useSideBySideDiff";
import { useVirtualList } from "@/composables/useVirtualList";
import { useI18n } from "@/composables/useI18n";
import { useRepo } from "@/composables/useRepo";
import { useLog } from "@/composables/useLog";
import { logError, logOpen, closeLog, showOutput, logErrorCount } from "@/composables/useProgress";
import GitOutputPanel from "./GitOutputPanel.vue";

const LINE_HEIGHT = 20;

type FlatItem =
  | { type: "hunk-header"; hunkIdx: number; hunk: DiffHunkWithWordDiff }
  | { type: "line"; hunkIdx: number; lineIdx: number; line: DiffLineWithWordDiff };

const { currentDiff, diffContext } = useDiff();
const { indexBusy } = useIndexActivity();
const { files, selectedFile, stageHunk, unstageHunk, discardHunk, applyLines } = useFiles();
const { repoInfo } = useRepo();
const { selectedCommitInfo } = useLog();
const { leftPanelRef, rightPanelRef } = useSyncScroll();
const { enrichAllHunks } = useSideBySideDiff();

const busyHunk = ref<number | null>(null);

// id строки = "<hunkIdx>:<lineIdxInHunkLines>"
const selectedLines = ref<Set<string>>(new Set());
const selAnchor = ref<string | null>(null);

const hasSelection = computed(() => selectedLines.value.size > 0);

function isSelectable(kind: string) {
  return kind === "added" || kind === "removed";
}

// Плоский список выделяемых строк в порядке отображения (для Shift-диапазона).
const selectableFlat = computed(() => {
  const arr: string[] = [];
  enrichedHunks.value.forEach((h, hi) => {
    h.lines.forEach((ln, li) => {
      if (isSelectable(ln.kind)) arr.push(`${hi}:${li}`);
    });
  });
  return arr;
});

function clearSelection() {
  selectedLines.value = new Set();
  selAnchor.value = null;
}

function onLineClick(hi: number, li: number, kind: string, ev: MouseEvent) {
  if (!isSelectable(kind)) return;
  const id = `${hi}:${li}`;
  if (ev.shiftKey && selAnchor.value) {
    const flat = selectableFlat.value;
    const a = flat.indexOf(selAnchor.value);
    const b = flat.indexOf(id);
    if (a !== -1 && b !== -1) {
      const [lo, hiIdx] = a <= b ? [a, b] : [b, a];
      selectedLines.value = new Set(flat.slice(lo, hiIdx + 1));
    }
  } else if (ev.ctrlKey || ev.metaKey) {
    const next = new Set(selectedLines.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedLines.value = next;
    selAnchor.value = id;
  } else {
    selectedLines.value = new Set([id]);
    selAnchor.value = id;
  }
}

// Группирует выделение по хункам, считая ordinal среди +/- строк хунка.
function buildSelectionPayload(): { raw: string; selected: number[] }[] {
  const result: { raw: string; selected: number[] }[] = [];
  enrichedHunks.value.forEach((h, hi) => {
    let ord = -1;
    const selected: number[] = [];
    h.lines.forEach((ln, li) => {
      if (isSelectable(ln.kind)) {
        ord++;
        if (selectedLines.value.has(`${hi}:${li}`)) selected.push(ord);
      }
    });
    if (selected.length > 0 && currentDiff.value) {
      result.push({ raw: currentDiff.value.hunks[hi].raw, selected });
    }
  });
  return result;
}

// Сброс выделения при смене файла/контекста.
watch([currentDiff, diffContext], clearSelection);

async function onSelectionAction(action: "stage" | "unstage" | "discard") {
  if (!hasSelection.value || busyHunk.value !== null) return;
  const payload = buildSelectionPayload();
  if (payload.length === 0) return;
  if (action === "discard") {
    const n = selectedLines.value.size;
    if (!window.confirm(i18n.value.diff.discardLinesConfirm.replace("{n}", String(n)))) {
      return;
    }
  }
  busyHunk.value = -1; // блокирует все кнопки на время операции
  try {
    await applyLines(action, currentDiff.value?.header ?? "", payload);
    clearSelection();
  } catch (e) {
    logError(`Selection ${action} failed: ${e}`);
  } finally {
    busyHunk.value = null;
  }
}

function onStageBtn(hi: number) {
  if (hasSelection.value) onSelectionAction("stage");
  else onHunkAction("stage", hi);
}
function onUnstageBtn(hi: number) {
  if (hasSelection.value) onSelectionAction("unstage");
  else onHunkAction("unstage", hi);
}
function onDiscardBtn(hi: number) {
  if (hasSelection.value) onSelectionAction("discard");
  else onHunkAction("discard", hi);
}

function hunkPatch(rawHunk: string): string {
  return (currentDiff.value?.header ?? "") + rawHunk;
}

async function onHunkAction(
  action: "stage" | "unstage" | "discard",
  hunkIdx: number,
) {
  const hunk = currentDiff.value?.hunks[hunkIdx];
  if (!hunk || busyHunk.value !== null) return;
  busyHunk.value = hunkIdx;
  try {
    const patch = hunkPatch(hunk.raw);
    if (action === "stage") await stageHunk(patch);
    else if (action === "unstage") await unstageHunk(patch);
    else await discardHunk(patch);
  } catch (e) {
    logError(`Hunk ${action} failed: ${e}`);
  } finally {
    busyHunk.value = null;
  }
}

const enrichedHunks = computed(() => {
  if (!currentDiff.value?.hunks) return [];
  return enrichAllHunks(currentDiff.value.hunks);
});

const flatItems = computed<FlatItem[]>(() => {
  const result: FlatItem[] = [];
  enrichedHunks.value.forEach((hunk, hunkIdx) => {
    result.push({ type: "hunk-header", hunkIdx, hunk });
    hunk.lines.forEach((line, lineIdx) => {
      result.push({ type: "line", hunkIdx, lineIdx, line });
    });
  });
  return result;
});

const { visibleItems, paddingTop, paddingBottom } = useVirtualList(flatItems, leftPanelRef);

const { i18n } = useI18n();

const currentHunkIndex = ref(0);

const diffFileName = computed(() => currentDiff.value?.path ?? selectedFile.value ?? "");

// Путь файла по частям: каталоги (.path-dir), разделители (.path-sep), имя
// (.path-name). Текст целиком прежний — «src/components/File.vue».
const pathParts = computed(() => {
  const p = diffFileName.value;
  const i = p.lastIndexOf("/");
  return i >= 0
    ? { dirs: p.slice(0, i).split("/"), name: p.slice(i + 1) }
    : { dirs: [] as string[], name: p };
});

// Бейдж состояния файла рядом с путём (.path-state; в скинах по умолчанию
// скрыт). Рабочая копия/индекс — состояние из списка файлов; коммит —
// по заголовку diff (new/deleted file mode, rename).
const FILE_STATE_BADGES: Record<string, { letter: string; cls: string; i18nKey: string }> = {
  modified: { letter: "M", cls: "st-m", i18nKey: "stModified" },
  added: { letter: "A", cls: "st-a", i18nKey: "stAdded" },
  deleted: { letter: "D", cls: "st-d", i18nKey: "stDeleted" },
  renamed: { letter: "R", cls: "st-r", i18nKey: "stRenamed" },
  conflicted: { letter: "C", cls: "st-c", i18nKey: "stConflicted" },
  untracked: { letter: "?", cls: "st-u", i18nKey: "stUntracked" },
};

const fileStateKey = computed<string | null>(() => {
  const d = currentDiff.value;
  if (!d) return null;
  if (diffContext.value === "unstaged" || diffContext.value === "staged") {
    const unstaged = diffContext.value === "unstaged";
    const file = files.value.find(f => f.path === d.path &&
      (unstaged ? f.staged === "unstaged" || f.staged === "partial" : f.staged === "staged" || f.staged === "partial"));
    const state = unstaged ? file?.worktree_state ?? file?.state : file?.state;
    if (state) return state;
  }
  if (/^new file mode/m.test(d.header)) return "added";
  if (/^deleted file mode/m.test(d.header)) return "deleted";
  if (/^rename from/m.test(d.header)) return "renamed";
  return "modified";
});

const fileStateBadge = computed(() => {
  const key = fileStateKey.value;
  const b = key ? FILE_STATE_BADGES[key] : undefined;
  if (!b) return null;
  const title = (i18n.value.files as Record<string, string>)[b.i18nKey] || key!;
  return { ...b, title };
});

// Контекст сторон (.side-ref; по умолчанию скрыт): что сравнивается слева
// и справа. Рабочая копия: индекс ↔ рабочая копия; индекс: HEAD ↔ индекс;
// коммит: первый родитель ↔ коммит.
function shortSha(oid: string | null | undefined): string {
  return oid ? oid.slice(0, 7) : "";
}

const sideRefs = computed<{ old: string; new: string } | null>(() => {
  if (!currentDiff.value) return null;
  const d = i18n.value.diff;
  if (diffContext.value === "unstaged") {
    return { old: fileStateKey.value === "untracked" ? "" : d.sideIndex, new: d.sideWorkingCopy };
  }
  if (diffContext.value === "staged") {
    const head = shortSha(repoInfo.value?.head_oid);
    return { old: head ? `HEAD · ${head}` : "HEAD", new: d.sideIndex };
  }
  if (diffContext.value === "commit") {
    const c = selectedCommitInfo.value;
    if (!c) return null;
    return { old: shortSha(c.parents[0]), new: c.short_oid || shortSha(c.oid) };
  }
  return null;
});

// «+N −N» по строкам текущего diff (.side-stat; по умолчанию скрыт).
const lineStats = computed(() => {
  let add = 0;
  let del = 0;
  for (const h of currentDiff.value?.hunks ?? []) {
    for (const l of h.lines) {
      if (l.kind === "added") add++;
      else if (l.kind === "removed") del++;
    }
  }
  return { add, del };
});

// Заголовок хунка по частям: диапазон «@@ -a,b +c,d @@» (.hunk-range) и
// остаток — контекст функции (.hunk-context, с ведущим пробелом), чтобы
// склеенный текст совпадал с прежним.
function splitHunkHeader(header: string): { range: string; context: string } {
  const m = /^(@@+ [^@]*@@+)([\s\S]*)$/.exec(header);
  return m ? { range: m[1], context: m[2] } : { range: header, context: "" };
}

const hunkHeaderParts = computed(() => enrichedHunks.value.map((h) => splitHunkHeader(h.header)));

// Плавающая плашка действий над выбранными строками (.selection-bar; по
// умолчанию скрыта). Те же обработчики, что у кнопок хунка при выделении.
const selectionBarOps = computed<"unstaged" | "staged" | null>(() => {
  if (!hasSelection.value) return null;
  return diffContext.value === "unstaged" || diffContext.value === "staged" ? diffContext.value : null;
});

const hasHunks = computed(() => enrichedHunks.value.length > 0);

// --- Бинарные файлы: превью изображений / уведомление ---
const IMG_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", avif: "image/avif",
};

const isBinary = computed(() => !!currentDiff.value?.binary);

function dataUrl(b64: string | null | undefined): string | null {
  if (!b64) return null;
  const ext = (currentDiff.value?.path.split(".").pop() ?? "").toLowerCase();
  return `data:${IMG_MIME[ext] ?? "image/png"};base64,${b64}`;
}
const oldImage = computed(() => dataUrl(currentDiff.value?.old_image));
const newImage = computed(() => dataUrl(currentDiff.value?.new_image));
const hasImagePreview = computed(() => !!(oldImage.value || newImage.value));

const binarySize = computed(() => {
  const n = currentDiff.value?.byte_size;
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
});

function goToPreviousHunk() {
  if (currentHunkIndex.value > 0) {
    currentHunkIndex.value--;
    scrollToHunk();
  }
}

function goToNextHunk() {
  if (currentHunkIndex.value < enrichedHunks.value.length - 1) {
    currentHunkIndex.value++;
    scrollToHunk();
  }
}

function scrollToHunk() {
  const idx = flatItems.value.findIndex(
    (item) => item.type === "hunk-header" && item.hunkIdx === currentHunkIndex.value,
  );
  if (idx !== -1 && leftPanelRef.value) {
    leftPanelRef.value.scrollTop = idx * LINE_HEIGHT;
  }
}
</script>

<template>
  <div class="diff-view">
    <div class="panel-title-bar">
      <div class="panel-tabs">
        <button
          class="panel-tab"
          :class="{ active: !logOpen }"
          @click="closeLog"
        >{{ i18n.diff.tabChanges }}</button>
        <button
          class="panel-tab"
          :class="{ active: logOpen }"
          @click="showOutput"
        >{{ i18n.diff.tabGitOutput }}<span
          v-if="logErrorCount > 0"
          class="tab-count"
          :title="i18n.diff.tabErrorsTitle.replace('{n}', String(logErrorCount))"
        >{{ logErrorCount }}</span></button>
      </div>
    </div>

    <GitOutputPanel v-show="logOpen" />

    <!-- Строка под вкладками: заголовки колонок + элементы управления diff
         (навигация по хункам, счётчик выделения) — по образцу VSCode. -->
    <div v-show="!logOpen && !isBinary" class="diff-subheader">
      <div class="sub-col">
        <span class="side-label-text">{{ i18n.diff.oldVersion }}</span>
        <span v-if="sideRefs?.old" class="side-ref">{{ sideRefs.old }}</span>
      </div>
      <div class="sub-divider" />
      <div class="sub-col">
        <span class="side-label-text">{{ i18n.diff.newVersion }}</span>
        <span v-if="sideRefs?.new" class="side-ref">{{ sideRefs.new }}</span>
        <span
          v-if="hasHunks"
          class="side-stat"
          :title="i18n.diff.sideStatsTitle.replace('{add}', String(lineStats.add)).replace('{del}', String(lineStats.del))"
        ><span class="stat-add">+{{ lineStats.add }}</span> <span class="stat-del">−{{ lineStats.del }}</span></span>
        <span v-if="diffFileName" class="diff-breadcrumb"><template v-for="(dir, di) in pathParts.dirs" :key="di"><span class="path-dir">{{ dir }}</span><span class="path-sep">/</span></template><span class="path-name">{{ pathParts.name }}</span></span>
        <span
          v-if="diffFileName && fileStateBadge"
          class="path-state"
          :class="fileStateBadge.cls"
          :title="fileStateBadge.title"
        >{{ fileStateBadge.letter }}</span>
        <div class="diff-actions">
          <span class="sel-counter" v-if="hasSelection">
            {{ i18n.diff.selectedCount.replace("{n}", String(selectedLines.size)) }}
          </span>
          <button
            class="diff-nav-btn"
            :disabled="!hasHunks || currentHunkIndex === 0"
            @click="goToPreviousHunk"
            :title="i18n.diff.prevHunk"
          >
            <svg width="14" height="14" viewBox="0 0 16 16">
              <path d="M8 3l-5 5h10z" fill="currentColor" />
            </svg>
          </button>
          <span class="hunk-counter" v-if="hasHunks">
            {{ currentHunkIndex + 1 }} / {{ enrichedHunks.length }}
          </span>
          <button
            class="diff-nav-btn"
            :disabled="!hasHunks || currentHunkIndex === enrichedHunks.length - 1"
            @click="goToNextHunk"
            :title="i18n.diff.nextHunk"
          >
            <svg width="14" height="14" viewBox="0 0 16 16">
              <path d="M8 13l5-5H3z" fill="currentColor" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <div v-show="!logOpen" class="diff-container">
      <!-- Бинарный файл: превью изображений (старая/новая версия) либо
           уведомление с размером для прочих бинарных файлов. -->
      <div v-if="isBinary" class="binary-view">
        <template v-if="hasImagePreview">
          <div class="binary-pane">
            <div class="side-label">{{ i18n.diff.oldVersion }}</div>
            <div class="binary-stage">
              <img v-if="oldImage" :src="oldImage" class="binary-img" alt="" />
              <span v-else class="binary-note">{{ i18n.diff.binaryAbsent }}</span>
            </div>
          </div>
          <div class="diff-divider" />
          <div class="binary-pane">
            <div class="side-label">{{ i18n.diff.newVersion }}</div>
            <div class="binary-stage">
              <img v-if="newImage" :src="newImage" class="binary-img" alt="" />
              <span v-else class="binary-note">{{ i18n.diff.binaryAbsent }}</span>
            </div>
          </div>
        </template>
        <div v-else class="binary-message">
          <span class="binary-title">{{ i18n.diff.binaryFile }}</span>
          <span v-if="binarySize" class="binary-sub">{{ binarySize }}</span>
        </div>
      </div>

      <!-- Файл без текстовых хунков (пустой, смена режима) — пояснение вместо
           пустой панели. Rename-файлы сюда не попадают: их содержимое
           догружается отдельным запросом в useDiff. -->
      <div v-else-if="currentDiff && !hasHunks" class="diff-empty">
        {{ i18n.diff.emptyDiff }}
      </div>

      <!-- Плашка действий над выбранными строками (опциональный хук скина,
           по умолчанию скрыта): те же действия, что у кнопок хунка. -->
      <div v-if="selectionBarOps" class="selection-bar">
        <span class="selection-bar-count">{{ i18n.diff.selectionLines.replace("{n}", String(selectedLines.size)) }}</span>
        <template v-if="selectionBarOps === 'unstaged'">
          <button class="selection-bar-btn primary" :disabled="busyHunk !== null || indexBusy" @click="onSelectionAction('stage')">{{ i18n.diff.stageLines }}</button>
          <button class="selection-bar-btn danger" :disabled="busyHunk !== null || indexBusy" @click="onSelectionAction('discard')">{{ i18n.diff.discardLines }}</button>
        </template>
        <button v-else class="selection-bar-btn primary" :disabled="busyHunk !== null || indexBusy" @click="onSelectionAction('unstage')">{{ i18n.diff.unstageLines }}</button>
      </div>

      <!-- LEFT: old version — placeholder for added lines -->
      <div ref="leftPanelRef" class="diff-side old">
        <div :style="{ height: paddingTop + 'px' }" />
        <template v-for="{ item, index } in visibleItems" :key="index">
          <div v-if="item.type === 'hunk-header'" class="hunk-header"><span class="hunk-title"><span class="hunk-range">{{ hunkHeaderParts[item.hunkIdx]?.range }}</span><span class="hunk-context">{{ hunkHeaderParts[item.hunkIdx]?.context }}</span></span></div>
          <template v-else-if="item.type === 'line'">
            <div v-if="item.line.kind === 'added'" class="diff-line placeholder-line" />
            <div
              v-else
              class="diff-line"
              :class="[
                item.line.kind,
                {
                  'line-selected': selectedLines.has(`${item.hunkIdx}:${item.lineIdx}`),
                  selectable: isSelectable(item.line.kind),
                },
              ]"
              @click="onLineClick(item.hunkIdx, item.lineIdx, item.line.kind, $event)"
            >
              <span class="line-no">{{ item.line.old_lineno ?? "" }}</span>
              <span class="line-prefix">{{ item.line.kind === "removed" ? "-" : " " }}</span>
              <span class="line-content">
                <template v-if="item.line.wordDiffs">
                  <span v-for="(span, spanIdx) in item.line.wordDiffs" :key="spanIdx" :class="['word-diff', span.kind]">{{ span.text }}</span>
                </template>
                <template v-else>{{ item.line.content }}</template>
              </span>
            </div>
          </template>
        </template>
        <div :style="{ height: paddingBottom + 'px' }" />
      </div>

      <div class="diff-divider" />

      <!-- RIGHT: new version — placeholder for removed lines -->
      <div ref="rightPanelRef" class="diff-side new">
        <div :style="{ height: paddingTop + 'px' }" />
        <template v-for="{ item, index } in visibleItems" :key="index">
          <div v-if="item.type === 'hunk-header'" class="hunk-header hunk-header-actions">
            <span class="hunk-header-text"><span class="hunk-range">{{ hunkHeaderParts[item.hunkIdx]?.range }}</span><span class="hunk-context">{{ hunkHeaderParts[item.hunkIdx]?.context }}</span></span>
            <span v-if="diffContext === 'unstaged'" class="hunk-btns">
              <button class="hunk-btn" :disabled="busyHunk !== null || indexBusy" @click="onStageBtn(item.hunkIdx)" :title="i18n.diff.stageHunkTitle">{{ i18n.diff.stageHunk }}</button>
              <button class="hunk-btn danger" :disabled="busyHunk !== null || indexBusy" @click="onDiscardBtn(item.hunkIdx)" :title="i18n.diff.discardHunkTitle">{{ i18n.diff.discardHunk }}</button>
            </span>
            <span v-else-if="diffContext === 'staged'" class="hunk-btns">
              <button class="hunk-btn" :disabled="busyHunk !== null || indexBusy" @click="onUnstageBtn(item.hunkIdx)" :title="i18n.diff.unstageHunkTitle">{{ i18n.diff.unstageHunk }}</button>
            </span>
          </div>
          <template v-else-if="item.type === 'line'">
            <div v-if="item.line.kind === 'removed'" class="diff-line placeholder-line" />
            <div
              v-else
              class="diff-line"
              :class="[
                item.line.kind,
                {
                  'line-selected': selectedLines.has(`${item.hunkIdx}:${item.lineIdx}`),
                  selectable: isSelectable(item.line.kind),
                },
              ]"
              @click="onLineClick(item.hunkIdx, item.lineIdx, item.line.kind, $event)"
            >
              <span class="line-no">{{ item.line.new_lineno ?? "" }}</span>
              <span class="line-prefix">{{ item.line.kind === "added" ? "+" : " " }}</span>
              <span class="line-content">
                <template v-if="item.line.wordDiffs">
                  <span v-for="(span, spanIdx) in item.line.wordDiffs" :key="spanIdx" :class="['word-diff', span.kind]">{{ span.text }}</span>
                </template>
                <template v-else>{{ item.line.content }}</template>
              </span>
            </div>
          </template>
        </template>
        <div :style="{ height: paddingBottom + 'px' }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.diff-view {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  height: 100%;
}

.panel-title-bar {
  gap: 8px;
}

/* VSCode-подобная полоса вкладок нижней панели (Changes | Git output) */
.panel-tabs {
  display: flex;
  align-items: stretch;
  height: 100%;
  margin-left: -8px;
}

.panel-tab {
  display: flex;
  align-items: center;
  height: 100%;
  padding: 0 12px;
  border: none;
  border-bottom: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  cursor: pointer;
  user-select: none;
}
.panel-tab:hover {
  color: var(--text-primary);
}
.panel-tab.active {
  color: var(--text-primary);
  border-bottom-color: var(--accent);
}

.diff-breadcrumb {
  margin-left: auto;
  font-size: var(--font-size-xs);
  color: var(--text-muted);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  min-width: 0;
}

.diff-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

/* Строка под вкладками: заголовки колонок Old/New Version + элементы управления */
.diff-subheader {
  display: flex;
  align-items: stretch;
  height: 26px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
  user-select: none;
}

.sub-col {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  overflow: hidden;
}

.sub-divider {
  width: 1px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.side-label-text {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  font-weight: 600;
  white-space: nowrap;
}

.diff-nav-btn {
  padding: 2px;
  border-radius: var(--radius);
  color: var(--text-muted);
  background: transparent;
  border: none;
  cursor: pointer;
  display: flex;
  align-items: center;
}

.diff-nav-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.diff-nav-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.hunk-counter {
  font-size: var(--font-size-xs);
  color: var(--text-muted);
  min-width: 40px;
  text-align: center;
}

.diff-container {
  flex: 1;
  display: flex;
  overflow: hidden;
  position: relative;
}

.diff-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: var(--font-size-sm);
  pointer-events: none;
  z-index: 1;
}

/* Бинарный файл рисуется поверх (пустых) текстовых панелей: их refs
   нужны useSyncScroll/useVirtualList, поэтому панели не размонтируем. */
.binary-view {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  background: var(--bg-primary);
}

.binary-pane {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: auto;
  min-width: 0;
}

.binary-stage {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.binary-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.binary-note {
  color: var(--text-muted);
  font-size: var(--font-size-sm);
}

.binary-message {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.binary-title {
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.binary-sub {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  font-family: var(--font-mono);
}

.diff-side {
  flex: 1;
  overflow-y: auto;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: var(--font-size-diff);
}

.side-label {
  position: sticky;
  top: 0;
  padding: 4px 8px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  font-weight: 600;
  z-index: 10;
  user-select: none;
}

.diff-divider {
  width: 1px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.hunk-section {
  margin-bottom: 4px;
}

.hunk-header {
  padding: 4px 8px;
  background: rgba(137, 180, 250, 0.08);
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
}

.hunk-header-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hunk-header-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hunk-btns {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.hunk-btn {
  padding: 1px 8px;
  border-radius: var(--radius);
  border: 1px solid var(--border-subtle);
  background: var(--bg-tertiary);
  color: var(--text-primary);
  font-size: var(--font-size-xs);
  cursor: pointer;
}

.hunk-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}

.hunk-btn.danger:hover:not(:disabled) {
  background: var(--diff-removed-bg);
  color: var(--red);
}

.hunk-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.diff-line {
  display: flex;
  white-space: pre;
  min-height: 20px;
  line-height: 1.5;
}

.diff-line.added {
  background: var(--diff-added-bg);
}

.diff-line.removed {
  background: var(--diff-removed-bg);
}

.diff-line.placeholder-line {
  min-height: 20px;
  background: rgba(69, 71, 90, 0.15);
}

.line-no {
  display: inline-block;
  width: 42px;
  padding: 0 8px;
  text-align: right;
  color: var(--text-muted);
  user-select: none;
  flex-shrink: 0;
}

.line-prefix {
  display: inline-block;
  width: 16px;
  text-align: center;
  user-select: none;
  flex-shrink: 0;
  color: var(--text-muted);
}

.removed .line-prefix {
  color: var(--red);
}

.added .line-prefix {
  color: var(--green);
}

.line-content {
  flex: 1;
  padding-right: 8px;
  white-space: pre;
}

.word-diff {
  transition: background-color 0.2s ease;
}

.word-diff.added {
  background: var(--diff-word-added-bg);
}

.word-diff.removed {
  background: var(--diff-word-removed-bg);
}

.diff-line.selectable {
  cursor: pointer;
}

.diff-line.line-selected {
  background: var(--accent-soft, rgba(137, 180, 250, 0.25));
  box-shadow: inset 2px 0 0 var(--blue, #89b4fa);
}

.sel-counter {
  font-size: var(--font-size-xs);
  color: var(--blue, #89b4fa);
  user-select: none;
}

/* Опциональные хуки скинов: в скинах по умолчанию скрыты, скин включает их
   правилом вида `:root[data-skin="<id>"] .side-ref { display: … }`
   (специфичность (0,3,0) выше scoped (0,2,0)). */
.tab-count,
.side-ref,
.side-stat,
.path-state,
.selection-bar {
  display: none;
}

.selection-bar {
  position: absolute;
  top: 8px;
  right: 20px;
  z-index: 3;
  align-items: center;
  gap: 6px;
  user-select: none;
}
</style>
