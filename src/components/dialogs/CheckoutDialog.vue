<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from "vue";
import { useBranches } from "@/composables/useBranches";
import { useDraggable } from "@/composables/useDraggable";
import { logError } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { highlight } from "@/utils/highlight";
import DialogSubtitle from "./DialogSubtitle.vue";
import DialogFooterCmd from "./DialogFooterCmd.vue";
import { gitCmd } from "./dialogParts";

const emit = defineEmits<{ close: []; checkedOut: [] }>();

const { branches, checkout } = useBranches();
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

const search = ref("");
const selectedBranch = ref<string | null>(null);
const busy = ref(false);
const searchInput = ref<HTMLInputElement | null>(null);

onMounted(() => nextTick(() => searchInput.value?.focus()));

const filteredBranches = computed(() => {
  const q = search.value.toLowerCase();
  if (!q) return branches.value;
  return branches.value.filter((b) =>
    b.name.toLowerCase().includes(q) ||
    (b.upstream && b.upstream.toLowerCase().includes(q))
  );
});

// Превью команды (опциональный хук скина) — как checkout в mutation.rs:
// локальная ветка — switch; remote — switch -c <локальное имя> <remote>.
const footerCmd = computed(() => {
  const b = branches.value.find((x) => x.name === selectedBranch.value);
  if (!b || b.is_current) return null;
  if (!b.is_remote) return gitCmd("switch", b.name);
  return gitCmd("switch", "-c", b.name.split("/").pop() ?? b.name, b.name);
});

async function handleCheckout() {
  if (!selectedBranch.value || busy.value) return;
  busy.value = true;
  try {
    await checkout(selectedBranch.value);
    emit("close");
    emit("checkedOut");
  } catch (e) {
    // Ошибка (грязное дерево/конфликт) уходит в Git output; диалог остаётся
    // открытым, чтобы пользователь увидел причину и мог повторить.
    logError(String(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal-dialog checkout-dialog" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.dialog.checkout.title }}</h3>
        <DialogSubtitle />
        <button class="close-btn" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <input
          ref="searchInput"
          v-model="search"
          type="text"
          :placeholder="i18n.dialog.checkout.searchPlaceholder"
          class="form-input search-input"
        />

        <div class="branch-list">
          <div
            v-for="branch in filteredBranches"
            :key="branch.name"
            class="branch-option"
            :class="{
              selected: selectedBranch === branch.name,
              current: branch.is_current,
            }"
            @click="selectedBranch = branch.name"
          >
            <span class="branch-option-name" v-html="highlight(branch.name, search)" />
            <span v-if="branch.is_current" class="current-badge">(current)</span>
            <span v-if="branch.is_remote" class="remote-hint">{{ i18n.dialog.checkout.willCreateLocal }}</span>
          </div>
        </div>
      </div>

      <div class="dialog-footer">
        <DialogFooterCmd :cmd="footerCmd" />
        <button class="btn btn-secondary" @click="$emit('close')">{{ i18n.dialog.checkout.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd></button>
        <button
          class="btn btn-primary"
          :disabled="busy || !selectedBranch || branches.find(b => b.name === selectedBranch)?.is_current"
          @click="handleCheckout"
        >
          {{ i18n.dialog.checkout.checkout }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.checkout-dialog {
  width: 400px;
}

.search-input {
  width: 100%;
  margin-bottom: 8px;
}

.branch-list {
  max-height: 200px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-tertiary);
}

.branch-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  cursor: pointer;
  font-size: var(--font-size-sm);
}
.branch-option:hover {
  background: var(--bg-hover);
}
.branch-option.selected {
  background: var(--bg-surface);
}
.branch-option.current {
  color: var(--accent);
}

.branch-option-name {
  flex: 1;
}

.current-badge {
  font-size: var(--font-size-xs);
  color: var(--accent);
}

.remote-hint {
  font-size: var(--font-size-xs);
  color: var(--text-muted);
  font-style: italic;
}
</style>
