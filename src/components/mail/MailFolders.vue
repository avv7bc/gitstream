<script setup lang="ts">
import { computed } from "vue";
import {
  Archive,
  FilePenLine,
  FolderClosed,
  Inbox,
  MailOpen,
  Mails,
  Send,
  ShieldAlert,
  Star,
  Trash2,
} from "@lucide/vue";
import { goFolder, mailLabels as t, type MailState, type Role } from "@/composables/useMail";

const { state: s } = defineProps<{ state: MailState }>();
const icons = {
  inbox: Inbox,
  sent: Send,
  drafts: FilePenLine,
  archive: Archive,
  trash: Trash2,
  spam: ShieldAlert,
  folder: FolderClosed,
  all: Mails,
};
const order: Role[] = ["sent", "drafts", "archive", "all", "spam", "trash", "folder"];
const others = computed(() =>
  s.folders.filter((f) => f.role !== "inbox").sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)),
);
const filters = [
  { filter: "all", label: "inbox", icon: Inbox },
  { filter: "unseen", label: "unseen", icon: MailOpen },
  { filter: "starred", label: "starred", icon: Star },
] as const;
</script>

<template>
  <div class="mail-folders">
    <div class="mail-heading">{{ t.folders }}</div>
    <button
      v-for="f in filters"
      :key="f.filter"
      :class="{ active: s.folder === 'INBOX' && s.filter === f.filter }"
      @click="goFolder(s, 'INBOX', f.filter)"
    >
      <component :is="f.icon" :size="15" /><span>{{ t[f.label] }}</span>
      <small v-if="f.filter !== 'starred' && s.unread">{{ s.unread }}</small>
    </button>
    <button
      v-for="f in others"
      :key="f.id"
      :title="f.name"
      :class="{ active: s.folder === f.id }"
      @click="goFolder(s, f.id)"
    >
      <component :is="icons[f.role]" :size="15" /><span>{{ f.role === "folder" ? f.name : t[f.role] }}</span>
    </button>
  </div>
</template>

<style scoped>
.mail-folders {
  height: 100%;
  overflow: auto;
  background: var(--bg-secondary);
}
.mail-heading {
  margin-bottom: 4px;
}
button {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 0 12px 0 16px;
  height: 28px;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
}
button:hover {
  background: var(--bg-hover);
}
button.active {
  background: var(--bg-active);
  color: var(--text-primary);
  box-shadow: inset 2px 0 var(--accent);
}
span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
svg {
  flex-shrink: 0;
}
small {
  margin-left: auto;
  background: var(--bg-hover);
  border-radius: 3px;
  padding: 1px 5px;
}
</style>
