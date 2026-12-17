<script setup lang="ts">
import { computed } from "vue";
import {
  Archive,
  ChevronDown,
  ChevronUp,
  FolderInput,
  Mail,
  MailOpen,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Star,
  Trash2,
} from "@lucide/vue";
import {
  goFolder,
  currentHeader,
  mailLabels as t,
  markSeen,
  moveMessage,
  openMessage,
  refreshMailbox,
  searchPage,
  toggleStar,
  visibleMessages,
  type MailState,
  type Role,
} from "@/composables/useMail";
const { state: s } = defineProps<{ state: MailState }>();
defineEmits<{ settings: [] }>();
const current = computed(() => currentHeader(s));
const rows = computed(() => visibleMessages(s));
const pos = computed(() => rows.value.findIndex((m) => m.uid === s.uid));
const disabled = computed(() => s.updating || s.loading || !current.value);
function target(role: Role) {
  return s.folders.find((f) => f.role === role)?.id;
}
const shortcuts = computed(() => [
  { icon: Archive, label: t.value.archive, dest: target("archive") ?? target("all") },
  { icon: ShieldAlert, label: t.value.spam, dest: target("spam") },
  { icon: Trash2, label: t.value.trash, dest: target("trash") },
]);
function move(e: Event) {
  const select = e.target as HTMLSelectElement;
  void moveMessage(s, select.value);
  select.value = "";
}
</script>

<template>
  <div class="mail-toolbar">
    <span class="mail-caption" :title="s.address"><Mail :size="16" />{{ t.mail }}</span>
    <button :disabled="s.loading || s.updating" :title="t.refresh" @click="refreshMailbox(s)">
      <RefreshCw :size="15" :class="{ spinning: s.loading }" /><span>{{ t.refresh }}</span>
    </button>
    <label class="search"
      ><Search :size="15" /><input
        :value="s.query"
        type="search"
        maxlength="200"
        :title="t.search"
        @keydown.enter.prevent="goFolder(s, s.folder, s.filter, 0, s.query.trim())"
        @input="searchPage(s, ($event.target as HTMLInputElement).value)"
        :placeholder="t.search"
    /></label>
    <div class="space" />
    <button
      v-for="item in shortcuts"
      :key="item.label"
      :title="item.label"
      :disabled="disabled || !item.dest || item.dest === s.folder"
      @click="item.dest && moveMessage(s, item.dest)"
    >
      <component :is="item.icon" :size="16" />
    </button>
    <i />
    <button
      :disabled="disabled"
      :title="current?.starred ? t.unstar : t.star"
      @click="current && toggleStar(s, current)"
    >
      <Star :size="16" :class="{ gold: current?.starred }" />
    </button>
    <button
      :disabled="disabled"
      :title="current?.seen ? t.unread : t.read"
      @click="current && markSeen(s, [current.uid], !current.seen)"
    >
      <Mail v-if="current?.seen" :size="16" /><MailOpen v-else :size="16" />
    </button>
    <label class="destination" :title="t.move">
      <FolderInput :size="16" />
      <select :aria-label="t.move" :disabled="disabled" @change="move">
        <option value="" disabled selected>{{ t.move }}</option>
        <option v-for="f in s.folders" :key="f.id" :value="f.id" :disabled="f.id === s.folder">
          {{ f.name }}
        </option>
      </select>
    </label>
    <i />
    <button :disabled="pos < 1 || s.updating" :title="t.previous" @click="openMessage(s, rows[pos - 1])">
      <ChevronUp :size="16" />
    </button>
    <button
      :disabled="pos < 0 || pos + 1 >= rows.length || s.updating"
      :title="t.next"
      @click="openMessage(s, rows[pos + 1])"
    >
      <ChevronDown :size="16" />
    </button>
    <button :title="t.settings" @click="$emit('settings')"><SlidersHorizontal :size="16" /></button>
  </div>
</template>

<style scoped>
.mail-toolbar,
.mail-caption,
button,
label {
  display: flex;
  align-items: center;
  gap: 6px;
}
.mail-toolbar {
  flex: none;
  height: var(--toolbar-height);
  padding: 0 8px;
  gap: 2px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
}
.mail-caption {
  padding: 0 12px 0 5px;
}
.space {
  flex: 1;
}
button,
.destination {
  justify-content: center;
  padding: 0 7px;
  height: 27px;
  border-radius: var(--radius);
}
button:enabled:hover,
.destination:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
button:disabled,
.destination:has(:disabled:not(option)) {
  opacity: 0.42;
  cursor: default;
}
i {
  width: 1px;
  height: 17px;
  background: var(--border);
  margin: 0 4px;
}
.search {
  position: relative;
  flex: 3;
  min-width: 50px;
  max-width: 540px;
  margin: 0 9px;
}
.search svg {
  position: absolute;
  left: 8px;
}
input {
  width: 100%;
  height: 27px;
  padding: 0 6px 0 29px;
}
.destination {
  position: relative;
}
select {
  position: absolute;
  inset: 0;
  width: 100%;
  opacity: 0;
  cursor: pointer;
}
.gold {
  fill: var(--yellow);
  color: var(--yellow);
}
.spinning {
  animation: rotate 1s linear infinite;
}
@keyframes rotate {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 820px) {
  span,
  .mail-caption {
    display: none;
  }
  button,
  .destination {
    padding: 0 4px;
  }
}
</style>
