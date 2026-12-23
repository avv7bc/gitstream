<script setup lang="ts">
// Ящики, папки и фильтры ленты.
import { computed, ref } from "vue";
import { useRepo } from "@/composables/useRepo";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { matchSmart, SMART_FILTERS, type SmartFilter } from "@/utils/mailThreads";
import SidebarChevron from "@/components/SidebarChevron.vue";
import MailIcon, { type MailIconName } from "./MailIcon.vue";

const { repoPath } = useRepo();
const { mailActive, accounts, folderThreads, messages, accountFilter, folder, smart, unreadBy, hasFilters, myEmails, laneColor, folderLabel, toggleAccount, toggleSmart, openFolder, resetFilters } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);

const ROLES = ["inbox", "sent", "drafts", "archive", "spam", "trash"] as const;
const SMART_ICON: Record<SmartFilter, MailIconName> = { unread: "mail", starred: "star", attachments: "clip", git: "branch", answer: "reply", people: "user", bots: "bell" };
const closed = ref(new Set(["acc"]));
function toggle(k: string) {
  const s = new Set(closed.value);
  if (!s.delete(k)) s.add(k);
  closed.value = s;
}
const accountOn = (id: string) => !accountFilter.value || accountFilter.value.has(id);
const count = (role: string) =>
  role === "inbox" ? messages.value.filter((m) => m.role === "inbox" && m.unread && accountOn(m.account)).length : role === "drafts" ? messages.value.filter((m) => m.role === "drafts" && accountOn(m.account)).length : 0;

// Сколько переписок пройдёт каждый отбор — считаем по текущей папке и учёткам.
const smartCount = computed(() => {
  const list = folderThreads.value;
  return Object.fromEntries(SMART_FILTERS.map((s) => [s, list.filter((x) => matchSmart(x, s, myEmails.value)).length])) as Record<SmartFilter, number>;
});
const custom = computed(() => accounts.value.filter((a) => accountOn(a.id)).flatMap((a) => a.folders.filter((f) => f.role === "custom").map((f) => ({ account: a.id, folder: f }))));
</script>

<template>
  <div class="mail-panel mail-filters sidebar-tree">
    <div class="panel-title-bar">
      <button v-if="!repoPath" class="toolbar-btn small" title="Git" @click="mailActive = false">
        <MailIcon name="back" />Git
      </button>
      <span class="panel-title mail-grow">{{ t.filters }}</span>
      <button v-if="hasFilters" class="toolbar-btn small" @click="resetFilters">{{ t.reset }}</button>
    </div>
    <div class="sections">
      <div class="section">
        <button class="section-header" :aria-expanded="!closed.has('fold')" @click="toggle('fold')">
          <SidebarChevron :expanded="!closed.has('fold')" />{{ t.filterFolders }}
        </button>
        <div v-if="!closed.has('fold')" class="section-items">
          <button v-for="r in ROLES" :key="r" class="sidebar-item mail-row" :class="{ selected: folder === r }" :aria-current="folder === r" @click="openFolder(r)">
            <MailIcon :name="r" /><span class="mail-ell">{{ t.folders[r] }}</span><span v-if="count(r)" class="section-count">{{ count(r) }}</span>
          </button>
        </div>
      </div>
      <div v-if="accounts.length > 1" class="section">
        <button class="section-header" :aria-expanded="!closed.has('acc')" @click="toggle('acc')">
          <SidebarChevron :expanded="!closed.has('acc')" />{{ t.filterAccounts }}
        </button>
        <div v-if="!closed.has('acc')" class="section-items">
          <div v-for="a in accounts" :key="a.id" class="mail-line">
            <button class="sidebar-item mail-row mail-grow" role="checkbox" :aria-checked="accountOn(a.id)" :title="a.email" @click="toggleAccount(a.id)">
              <span class="mail-cb" :class="{ on: accountOn(a.id) }"><MailIcon v-if="accountOn(a.id)" name="check" :size="10" /></span>
              <span class="mail-dot" :style="{ background: laneColor(a.id) }" /><span class="mail-ell">{{ a.name }}</span>
              <span v-if="unreadBy.get(a.id)" class="section-count">{{ unreadBy.get(a.id) }}</span>
            </button>
          </div>
        </div>
      </div>
      <div class="section">
        <button class="section-header" :aria-expanded="!closed.has('smart')" @click="toggle('smart')">
          <SidebarChevron :expanded="!closed.has('smart')" />{{ t.filterSmart }}
        </button>
        <div v-if="!closed.has('smart')" class="section-items">
          <button v-for="s in SMART_FILTERS" :key="s" class="sidebar-item mail-row" role="checkbox" :aria-checked="smart.has(s)" @click="toggleSmart(s)">
            <span class="mail-cb" :class="{ on: smart.has(s) }"><MailIcon v-if="smart.has(s)" name="check" :size="10" /></span>
            <MailIcon :name="SMART_ICON[s]" /><span class="mail-ell">{{ t.smart[s] }}</span><span class="section-count">{{ smartCount[s] }}</span>
          </button>
        </div>
      </div>
      <div v-if="custom.length" class="section">
        <button class="section-header" :aria-expanded="!closed.has('custom')" @click="toggle('custom')">
          <SidebarChevron :expanded="!closed.has('custom')" />{{ t.filterCustom }}
        </button>
        <div v-if="!closed.has('custom')" class="section-items">
          <button
            v-for="c in custom" :key="c.account + c.folder.path" class="sidebar-item mail-row"
            :class="{ selected: typeof folder !== 'string' && folder.account === c.account && folder.path === c.folder.path }"
            @click="openFolder({ account: c.account, path: c.folder.path })"
          >
            <span class="mail-dot" :style="{ background: laneColor(c.account) }" /><span class="mail-ell" :title="c.folder.name">{{ folderLabel(c.folder) }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
