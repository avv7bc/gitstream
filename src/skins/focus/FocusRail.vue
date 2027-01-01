<script setup lang="ts">
// Узкая иконочная рейка скина Focus: разделы навигатора + палитра и параметры.
// Клик по разделу открывает/закрывает выдвижной навигатор (логика — в раскладке).
import { computed } from "vue";
import { useBranches } from "@/composables/useBranches";
import { useRepo } from "@/composables/useRepo";
import FxIcon from "./FxIcon.vue";
import type { FxIconName } from "./icons";
import type { RailSection } from "./types";
import { useFocusI18n } from "./i18n";

const props = defineProps<{
  /** Открыт ли навигатор. */
  open: boolean;
  mailActive: boolean;
  /** Активный раздел (подсвечивается, пока навигатор открыт). */
  active: RailSection | null;
}>();

const emit = defineEmits<{
  select: [section: RailSection];
  palette: [];
  settings: [];
}>();

const t = useFocusI18n();
const { branches, tags, stashes, remotes } = useBranches();
const { repoPath } = useRepo();

const items = computed<{ id: RailSection; icon: FxIconName; label: string; count: number }[]>(() => {
  const hasRepo = !!repoPath.value;
  return [
    { id: "repos", icon: "repo", label: t.value.rail.repos, count: 0 },
    {
      id: "branches",
      icon: "branch",
      label: t.value.rail.branches,
      count: hasRepo ? branches.value.filter((b) => !b.is_remote).length : 0,
    },
    { id: "tags", icon: "tag", label: t.value.rail.tags, count: hasRepo ? tags.value.length : 0 },
    { id: "stashes", icon: "stash", label: t.value.rail.stashes, count: hasRepo ? stashes.value.length : 0 },
    { id: "remotes", icon: "remote", label: t.value.rail.remotes, count: hasRepo ? remotes.value.length : 0 },
  ];
});

function fmt(n: number): string {
  return n > 99 ? "99+" : String(n);
}

const isOn = (id: RailSection) => props.open && props.active === id;
</script>

<template>
  <nav class="fx-rail" :aria-label="t.rail.nav">
    <button
      v-for="it in items"
      :key="it.id"
      type="button"
      class="rb"
      :disabled="mailActive && it.id !== 'repos'"
      :class="{ on: isOn(it.id) }"
      :data-tip="it.label"
      :aria-label="it.label"
      :aria-pressed="isOn(it.id)"
      @click="emit('select', it.id)"
    >
      <FxIcon :name="it.icon" :size="18" />
      <span v-if="it.count > 0 && (it.id === 'branches' || it.id === 'stashes')" class="ct">{{ fmt(it.count) }}</span>
    </button>

    <span class="sp" />
    <slot />

    <button
      type="button"
      class="rb rb-pal"
      :disabled="mailActive"
      :data-tip="`${t.rail.palette} · Ctrl P`"
      :aria-label="t.rail.palette"
      aria-keyshortcuts="Control+P"
      @click="emit('palette')"
    >
      <FxIcon name="search" :size="18" />
    </button>
    <span class="pal-hint" aria-hidden="true">Ctrl P</span>
    <button
      type="button"
      class="rb"
      :data-tip="`${t.rail.settings} · Alt P`"
      :aria-label="t.rail.settings"
      aria-keyshortcuts="Alt+P"
      @click="emit('settings')"
    >
      <FxIcon name="sliders" :size="18" />
    </button>
  </nav>
</template>

<style scoped>
.fx-rail {
  position: relative;
  z-index: 6;
  width: 52px;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 10px 0;
  background: var(--bg-primary);
  border-right: 1px solid var(--border-subtle);
}
.sp {
  flex: 1;
}

.rb {
  position: relative;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 9px;
  border: 0;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}
.rb:disabled, .rb-pal:disabled + .pal-hint {
  opacity: 0.4;
  cursor: not-allowed;
}
.rb:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.rb:active:not(:disabled) {
  transform: translateY(1px);
}
.rb.on {
  color: var(--fx-accent-hi);
  background: var(--fx-accent-soft);
}
.rb:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.ct {
  position: absolute;
  top: 2px;
  right: 1px;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 8px;
  font: 600 9px/13px var(--font-mono);
  text-align: center;
  background: var(--fx-elev);
  color: var(--text-secondary);
  border: 1px solid var(--border);
  font-variant-numeric: tabular-nums;
}
.rb.on .ct {
  color: var(--fx-accent-hi);
  border-color: var(--fx-accent-line);
}

/* Тултип справа от иконки (как в макете) */
.rb::after {
  content: attr(data-tip);
  position: absolute;
  left: calc(100% + 10px);
  top: 50%;
  transform: translate(-4px, -50%);
  white-space: nowrap;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--fx-elev);
  border: 1px solid var(--border);
  color: var(--text-primary);
  font: 12px/1.3 var(--font-sans);
  box-shadow: var(--fx-shadow-md);
  opacity: 0;
  pointer-events: none;
  z-index: 50;
  transition: opacity 0.12s, transform 0.12s var(--fx-ease);
}
.rb:hover:not(:disabled)::after,
.rb:focus-visible::after {
  opacity: 1;
  transform: translate(0, -50%);
}

/* Видимая подсказка клавиши палитры под иконкой поиска */
.pal-hint {
  margin: -2px 0 6px;
  padding: 1px 4px;
  font: 500 9px/1.3 var(--font-mono);
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 4px;
  background: var(--fx-raised);
  white-space: nowrap;
  letter-spacing: 0.02em;
}
</style>
