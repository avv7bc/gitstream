<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { useFiles } from "@/composables/useFiles";
import { useDraggable } from "@/composables/useDraggable";
import { logError } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import type { FileStatus } from "@/types";
import DialogSubtitle from "./DialogSubtitle.vue";
import { statusLetter, statusI18nKey } from "./dialogParts";

const emit = defineEmits<{ close: [] }>();

const { files, selectedPaths: fileListSelection, discardFiles, unstageFiles, deleteFiles, refresh } = useFiles();
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

const revertTo = ref<"head" | "index">("head");

// Файлы с изменениями (не чистые). Показываем выбранные в FileList; если
// выбора нет (или он не пересекается со списком) — все подходящие файлы.
// Исключаем только синтетические unchanged-файлы (режим «показать все файлы»);
// untracked попадают в список — Discard удаляет их с диска (как SmartGit).
const changedFiles = computed(() => {
  const base = files.value.filter((f) => f.state !== "unchanged");
  const sel = base.filter((f) => fileListSelection.value.includes(f.path));
  return sel.length > 0 ? sel : base;
});

// Selection state: file path -> checked
const selected = ref<Record<string, boolean>>({});
const busy = ref(false);

// Синхронизация чекбоксов с актуальным списком файлов (новые отмечены,
// исчезнувшие убраны) — иначе изменение статуса после монтирования оставило бы
// новые файлы неотмеченными.
watch(
  changedFiles,
  (list) => {
    const paths = new Set(list.map((f) => f.path));
    for (const f of list) {
      if (selected.value[f.path] === undefined) selected.value[f.path] = true;
    }
    for (const key of Object.keys(selected.value)) {
      if (!paths.has(key)) delete selected.value[key];
    }
  },
  { immediate: true }
);

const selectedPaths = computed(() =>
  Object.entries(selected.value).filter(([, v]) => v).map(([k]) => k)
);

const canDiscard = computed(() => !busy.value && selectedPaths.value.length > 0);

function statusTitle(f: FileStatus): string {
  return (i18n.value.files as Record<string, string>)[statusI18nKey(f.state)] || f.state;
}

function fileName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1];
}

function fileDir(path: string): string {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

async function handleDiscard() {
  if (!canDiscard.value) return;
  const paths = selectedPaths.value;

  // busy блокирует повторный запуск деструктивной операции (двойной клик).
  busy.value = true;
  try {
    // Untracked-файлы git restore/unstage не знает — их Discard удаляет с диска
    // (как SmartGit). Tracked-файлы откатываем через restore.
    const untrackedSet = new Set(
      files.value.filter((f) => f.state === "untracked").map((f) => f.path)
    );
    const untracked = paths.filter((p) => untrackedSet.has(p));
    const tracked = paths.filter((p) => !untrackedSet.has(p));

    if (untracked.length > 0) await deleteFiles(untracked);

    if (tracked.length > 0) {
      if (revertTo.value === "head") {
        // Unstage first, then discard working tree changes
        await unstageFiles(tracked);
        await discardFiles(tracked);
      } else {
        // Revert to index = just discard working tree changes
        await discardFiles(tracked);
      }
    }
    await refresh();
    emit("close");
  } catch (e) {
    // Ошибка уходит в Git output; диалог остаётся открытым.
    logError(String(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')" @keydown.escape="$emit('close')" tabindex="-1">
    <div class="modal-dialog discard-dialog" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.dialog.discard.title }}</h3>
        <DialogSubtitle />
        <button class="close-btn" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <p class="dialog-hint">{{ i18n.dialog.discard.hint }}</p>
        <p class="dialog-subhint">{{ i18n.dialog.discard.subhint }}</p>

        <div class="revert-to">
          <span class="revert-label">{{ i18n.dialog.discard.revertTo }}</span>
          <!-- .seg-control: хук скина (сегментный переключатель); здесь display: contents — раскладка как прежде -->
          <div class="seg-control revert-seg" role="radiogroup" :aria-label="i18n.dialog.discard.revertTo">
            <label class="radio-label">
              <input type="radio" v-model="revertTo" value="head" />
              <span>{{ i18n.dialog.discard.head }}</span>
            </label>
            <label class="radio-label">
              <input type="radio" v-model="revertTo" value="index" />
              <span>{{ i18n.dialog.discard.index }}</span>
            </label>
          </div>
        </div>

        <div class="file-table">
          <div class="file-table-header">
            <span class="col-check"></span>
            <span class="file-status-badge" aria-hidden="true"></span>
            <span class="col-name">{{ i18n.dialog.discard.name }}</span>
            <span class="col-dir">{{ i18n.dialog.discard.directory }}</span>
          </div>
          <div class="file-table-body">
            <label
              v-for="f in changedFiles"
              :key="f.path"
              class="file-row"
            >
              <input type="checkbox" v-model="selected[f.path]" class="col-check" />
              <span class="file-status-badge" :data-st="f.state" :title="statusTitle(f)">{{ statusLetter(f.state) }}</span>
              <span class="col-name">{{ fileName(f.path) }}</span>
              <span class="col-dir">{{ fileDir(f.path) }}</span>
            </label>
          </div>
        </div>
      </div>

      <div class="dialog-footer">
        <button class="btn btn-danger" :disabled="!canDiscard" @click="handleDiscard">{{ i18n.dialog.discard.discard }}</button>
        <div class="footer-spacer"></div>
        <button class="btn btn-secondary" @click="$emit('close')">{{ i18n.dialog.discard.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd></button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.discard-dialog {
  width: 520px;
}

.dialog-hint {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 4px;
}

.dialog-subhint {
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  margin-bottom: 16px;
  line-height: 1.4;
}

.revert-to {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

/* обёртка радиокнопок для скинов (.seg-control) — в раскладке не участвует */
.revert-seg {
  display: contents;
}

.revert-label {
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
}

.radio-label {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-size-sm);
  cursor: pointer;
}
.radio-label input {
  accent-color: var(--accent);
}

.file-table {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}

.file-table-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  background: var(--bg-tertiary);
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-xs);
  font-weight: 600;
  color: var(--text-muted);
}

.file-table-body {
  max-height: 200px;
  overflow-y: auto;
}

.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  font-size: var(--font-size-sm);
  cursor: pointer;
}
.file-row:hover {
  background: var(--bg-hover);
}

.col-check {
  width: 20px;
  flex-shrink: 0;
  accent-color: var(--accent);
}

.col-name {
  width: 180px;
  flex-shrink: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.col-dir {
  flex: 1;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.footer-spacer {
  flex: 1;
}

.dialog-footer {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
