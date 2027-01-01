<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { RepositoryTab } from "@/composables/useRepoTabs";
import { useI18n } from "@/composables/useI18n";

const props = defineProps<{
  tabs: RepositoryTab[];
  active: string | null;
  opening: string | null;
  disabled: boolean;
}>();
const emit = defineEmits<{
  open: [tab: RepositoryTab];
  close: [path: string];
  add: [];
}>();
const { i18n } = useI18n();
const list = ref<HTMLElement | null>(null);
const focusedPath = ref<string | null>(null);
watch(() => props.active, path => {
  focusedPath.value = path;
  void nextTick(() => list.value?.querySelector(".repository-tab[aria-selected=true]")?.scrollIntoView({
    block: "nearest", inline: "nearest",
  }));
}, { immediate: true });

watch(() => props.tabs, entries => {
  if (!entries.some(tab => tab.path === focusedPath.value)) focusedPath.value = props.active;
});

function moveFocus(event: KeyboardEvent, index: number) {
  const count = props.tabs.length;
  let next: number;
  switch (event.key) {
    case "ArrowRight": next = (index + 1) % count; break;
    case "ArrowLeft": next = (index + count - 1) % count; break;
    case "Home": next = 0; break;
    case "End": next = count - 1; break;
    case "Delete":
      if (props.disabled) return;
      event.preventDefault();
      emit("close", props.tabs[index].path);
      return;
    default: return;
  }
  event.preventDefault();
  const tab = list.value?.querySelectorAll<HTMLButtonElement>(".repository-tab")[next];
  tab?.focus();
}

function requestClose(path: string, event: MouseEvent) {
  if (event.button !== 1 || props.disabled) return;
  event.preventDefault();
  emit("close", path);
}
</script>

<template>
  <div class="repository-tabs">
    <div ref="list" class="repository-tab-list" role="tablist" :aria-label="i18n.repoTabs.label">
      <div v-for="(tab, index) in tabs" :key="tab.path" class="repository-tab-item" role="presentation"
        :class="{ 'is-active': tab.path === active, 'is-opening': tab.path === opening }"
        @auxclick="requestClose(tab.path, $event)">
        <button type="button" class="repository-tab" role="tab" :aria-selected="tab.path === active"
          :aria-busy="tab.path === opening" :title="tab.path" :disabled="disabled"
          :tabindex="tab.path === (focusedPath ?? tabs[0]?.path) ? 0 : -1"
          @focus="focusedPath = tab.path" @click="emit('open', tab)" @keydown="moveFocus($event, index)">
          {{ tab.name }}
        </button>
        <button type="button" class="repository-tab-close" :disabled="disabled"
          :title="i18n.repoTabs.close.replace('{name}', tab.name)"
          :aria-label="i18n.repoTabs.close.replace('{name}', tab.name)" @click="emit('close', tab.path)">×</button>
      </div>
    </div>
    <button type="button" class="repository-tab-add" :disabled="disabled"
      :aria-label="i18n.repos.addRepository" :title="i18n.repos.addRepository" @click="emit('add')">+</button>
  </div>
</template>

<style scoped>
.repository-tabs {
  flex: none;
  display: flex;
  padding-inline: 5px;
  min-width: 0;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
}
.repository-tab-list {
  display: flex;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: thin;
}
.repository-tab-item {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  max-width: 200px;
  min-height: 29px;
  border-inline-end: 1px solid var(--border-subtle);
}
.repository-tab-item.is-active {
  box-shadow: inset 0 -2px var(--accent);
  background: var(--bg-primary);
}
.repository-tab-item.is-opening { background: var(--bg-active); }
.repository-tab-item:hover { background: var(--bg-hover); }
.repository-tabs button {
  background: transparent;
  border: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.repository-tabs button:disabled { cursor: default; }
.repository-tabs button:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.repository-tab {
  min-width: 0;
  align-self: stretch;
  overflow: hidden;
  padding: 3px 4px 3px 9px;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: var(--font-size-sm);
  text-align: left;
}
.repository-tab[aria-selected="true"] { color: var(--text-primary); }
.repository-tab-add,
.repository-tab-close {
  flex: none;
  width: 25px;
  height: 24px;
  margin: 0 2px;
  border-radius: var(--radius);
  font-size: 15px;
}
.repository-tab-add { align-self: center; }
.repository-tab-add:hover:not(:disabled),
.repository-tab-close:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--bg-surface);
}
</style>
