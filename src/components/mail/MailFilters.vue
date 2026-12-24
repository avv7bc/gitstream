<script setup lang="ts">
// Ящики, папки и фильтры ленты.
import { computed, ref, watch } from "vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { mailIntervals } from "@/utils/mailPreferences";
import { useRepo } from "@/composables/useRepo";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { matchSmart, SMART_FILTERS, type SmartFilter } from "@/utils/mailThreads";
import SidebarChevron from "@/components/SidebarChevron.vue";
import MailIcon, { type MailIconName } from "./MailIcon.vue";

const { repoPath } = useRepo();
const { lettersIn, requestClear, tools, showTools, openSmart, outbox, prefs, accountOf, foldersFor, sync, mailActive, accounts, folderThreads, messages, accountFilter, folder, smart, unreadBy, hasFilters, myEmails, laneColor, folderLabel, toggleAccount, toggleSmart, openFolder, resetFilters } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);

const ROLES = ["inbox", "sent", "drafts", "archive", "spam", "trash"] as const;
const SMART_ICON: Record<SmartFilter, MailIconName> = { unread: "mail", starred: "star", attachments: "clip", answer: "reply", waiting: "sent", people: "user", bots: "bell" };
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

const labels = computed(() => t.value.preferences);
const menu = ref<{ x: number; y: number; target: typeof folder.value; settings: boolean } | null>(null);
const menuElement = useMenuPosition(menu);
const clearCount = computed(() => menu.value ? lettersIn(menu.value.target).length : 0);
function clearFolder() {
  if (menu.value) requestClear(menu.value.target);
  menu.value = null;
}
const targets = computed(() => menu.value ? foldersFor(menu.value.target) : []);
type Target = typeof targets.value[number];
function defaultInterval(x: Target) {
  const role = accountOf(x.account)?.folders.find(f => f.path === x.path)?.role;
  if (role === "inbox") return prefs.value.schedules[x.account]?.minutes ?? prefs.value.minutes;
  return role === "sent" ? 30 : role === "drafts" ? 15 : 0;
}
const minutes = (x: Target) => prefs.value.intervals[x.account]?.[x.path] ?? defaultInterval(x);
const allBackground = computed(() => targets.value.every(x => minutes(x) > 0));
function setIntervalFor(x: Target, n: number) {
  const paths = { ...prefs.value.intervals[x.account] };
  if (n < 0) delete paths[x.path];
  prefs.value.intervals[x.account] = n < 0 ? paths : { ...paths, [x.path]: n };
}
function toggleBackground() {
  const enable = !allBackground.value;
  for (const x of targets.value) setIntervalFor(x, enable ? minutes(x) || defaultInterval(x) || 30 : 0);
  menu.value = null;
}
function showMenu(e: MouseEvent, target: typeof folder.value) {
  if (!foldersFor(target).length) return;
  menu.value = { x: e.clientX, y: e.clientY, target, settings: false };
}
function refresh(full = false) {
  for (const x of targets.value) void sync(x.account, x.path, full ? "full" : "manual");
  menu.value = null;
}
watch(menu, value => { if (value) menuElement.value?.focus(); }, { flush: "post" });
watch([accountFilter, mailActive, folder], () => { menu.value = null; });
</script>

<template>
  <div class="mail-panel mail-filters sidebar-tree">
    <div class="panel-title-bar">
      <button v-if="!repoPath" class="toolbar-btn small" v-tooltip="t.backToGit" @click="mailActive = false">
        <MailIcon name="back" />Git
      </button>
      <span class="panel-title mail-grow">{{ t.filters }}</span>
      <button v-if="hasFilters" class="toolbar-btn small" v-tooltip="t.resetFilters" @click="resetFilters">{{ t.reset }}</button>
    </div>
    <div class="sections">
      <div class="section">
        <button class="section-header" :aria-expanded="!closed.has('fold')" v-tooltip="t.filterFolders" @click="toggle('fold')">
          <SidebarChevron :expanded="!closed.has('fold')" />{{ t.filterFolders }}
        </button>
        <div v-if="!closed.has('fold')" class="section-items">
          <button v-for="r in ROLES" :key="r" class="sidebar-item mail-row" :class="{ selected: folder === r }" :aria-current="folder === r" v-tooltip="t.open + ' · ' + t.folders[r]" @click="openFolder(r)" @contextmenu.prevent.stop="showMenu($event, r)">
            <MailIcon :name="r" /><span class="mail-ell">{{ t.folders[r] }}</span><span v-if="count(r)" class="section-count">{{ count(r) }}</span>
          </button>
        </div>
      </div>
      <div class="section">
        <button class="sidebar-item mail-row" v-tooltip="t.work.outbox" @click="showTools('outbox')"><MailIcon name="sent" /><span class="mail-ell">{{ t.work.outbox }}</span><span v-if="outbox.length" class="section-count">{{ outbox.length }}</span></button>
        <button class="sidebar-item mail-row" v-tooltip="t.work.reminders" @click="showTools('reminders')"><MailIcon name="bell" /><span class="mail-ell">{{ t.work.reminders }}</span><span v-if="tools.reminders.length" class="section-count">{{ tools.reminders.length }}</span></button>
        <button v-for="view in tools.smart" :key="view.id" class="sidebar-item mail-row" v-tooltip="view.name + ' · ' + view.query" @click="openSmart(view)"><MailIcon name="search" /><span class="mail-ell">{{ view.name }}</span></button>
      </div>
      <div v-if="accounts.length > 1" class="section">
        <button class="section-header" :aria-expanded="!closed.has('acc')" v-tooltip="t.filterAccounts" @click="toggle('acc')">
          <SidebarChevron :expanded="!closed.has('acc')" />{{ t.filterAccounts }}
        </button>
        <div v-if="!closed.has('acc')" class="section-items">
          <div v-for="a in accounts" :key="a.id" class="mail-line">
            <button class="sidebar-item mail-row mail-grow" role="checkbox" :aria-checked="accountOn(a.id)" v-tooltip="a.email" @click="toggleAccount(a.id)">
              <span class="mail-cb" :class="{ on: accountOn(a.id) }"><MailIcon v-if="accountOn(a.id)" name="check" :size="10" /></span>
              <span class="mail-dot" :style="{ background: laneColor(a.id) }" /><span class="mail-ell">{{ a.name }}</span>
              <span v-if="unreadBy.get(a.id)" class="section-count">{{ unreadBy.get(a.id) }}</span>
            </button>
          </div>
        </div>
      </div>
      <div class="section">
        <button class="section-header" :aria-expanded="!closed.has('smart')" v-tooltip="t.filterSmart" @click="toggle('smart')">
          <SidebarChevron :expanded="!closed.has('smart')" />{{ t.filterSmart }}
        </button>
        <div v-if="!closed.has('smart')" class="section-items">
          <button v-for="s in SMART_FILTERS" :key="s" class="sidebar-item mail-row" role="checkbox" :aria-checked="smart.has(s)" v-tooltip="(smart.has(s) ? t.removeFilter : t.filterSmart) + ' · ' + t.smart[s]" @click="toggleSmart(s)">
            <span class="mail-cb" :class="{ on: smart.has(s) }"><MailIcon v-if="smart.has(s)" name="check" :size="10" /></span>
            <MailIcon :name="SMART_ICON[s]" /><span class="mail-ell">{{ t.smart[s] }}</span><span class="section-count">{{ smartCount[s] }}</span>
          </button>
        </div>
      </div>
      <div v-if="custom.length" class="section">
        <button class="section-header" :aria-expanded="!closed.has('custom')" v-tooltip="t.filterCustom" @click="toggle('custom')">
          <SidebarChevron :expanded="!closed.has('custom')" />{{ t.filterCustom }}
        </button>
        <div v-if="!closed.has('custom')" class="section-items">
          <button
            v-for="c in custom" :key="c.account + c.folder.path" class="sidebar-item mail-row"
            :class="{ selected: typeof folder !== 'string' && folder.account === c.account && folder.path === c.folder.path }"
            @contextmenu.prevent.stop="showMenu($event, { account: c.account, path: c.folder.path })"
            v-tooltip="t.open + ' · ' + folderLabel(c.folder)" @click="openFolder({ account: c.account, path: c.folder.path })"
          >
            <span class="mail-dot" :style="{ background: laneColor(c.account) }" /><span class="mail-ell">{{ folderLabel(c.folder) }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
  <Teleport to="body">
    <template v-if="menu">
      <div class="ctx-backdrop" @mousedown="menu = null" @contextmenu.prevent="menu = null" />
      <div ref="menuElement" class="ctx-menu mail-menu" :class="{ 'folder-settings': menu.settings }" role="menu" tabindex="-1"
        :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @keydown.esc.stop="menu = null">
        <template v-if="menu.settings">
          <button class="ctx-item" v-tooltip="t.wizard.back" @click="menu = { ...menu, settings: false }"><MailIcon name="back" /> {{ labels.folderSettings }}</button>
          <label v-for="x in targets" :key="x.account + x.path">
            <span class="mail-ell">{{ accountOf(x.account)?.name }}</span>
            <select class="vs-select" :value="prefs.intervals[x.account]?.[x.path] ?? -1" @change="setIntervalFor(x, Number(($event.target as HTMLSelectElement).value))">
              <option :value="-1">{{ labels.defaultInterval }} ({{ defaultInterval(x) ? defaultInterval(x) + ' ' + i18n.settings.minutes : labels.onOpen }})</option>
              <option :value="0">{{ labels.onOpen }}</option>
              <option v-for="n in mailIntervals" :key="n" :value="n">{{ n }} {{ i18n.settings.minutes }}</option>
            </select>
          </label>
          <div class="mail-dim">{{ prefs.auto ? labels.activeHint : labels.paused }}</div>
        </template>
        <template v-else>
          <button class="ctx-item" role="menuitem" v-tooltip="labels.refresh" @click="refresh()">{{ labels.refresh }}</button>
          <button class="ctx-item ctx-item--keyed" role="menuitemcheckbox" :aria-checked="allBackground" v-tooltip="labels.folderBackground" @click="toggleBackground">
            {{ labels.folderBackground }}<MailIcon v-if="allBackground" name="check" />
          </button>
          <button class="ctx-item ctx-item--keyed" role="menuitem" v-tooltip="labels.folderSettings" @click="menu = { ...menu, settings: true }">{{ labels.folderSettings }}<span>›</span></button>
          <div class="ctx-separator" role="separator" />
          <button class="ctx-item" role="menuitem" v-tooltip="labels.resync" @click="refresh(true)">{{ labels.resync }}</button>
          <div class="ctx-separator" role="separator" />
          <button class="ctx-item ctx-danger" role="menuitem" :disabled="!clearCount" v-tooltip="t.work.clearFolder" @click="clearFolder">{{ t.work.clearFolder }}…<span v-if="clearCount"> · {{ clearCount }}</span></button>
        </template>
      </div>
    </template>
  </Teleport>
</template>

<style scoped src="@/styles/context-menu.css"></style>
<style scoped>
.folder-settings { width: min(390px, calc(100vw - 8px)); max-height: calc(100vh - 8px); overflow: auto; font-size: var(--font-size-sm); }
.folder-settings label { display: flex; padding: 5px 12px; align-items: center; gap: 8px; }
.folder-settings select { width: min(68%, 235px); flex-shrink: 0; margin-left: auto; }
.folder-settings .mail-dim { padding: 6px 12px; white-space: normal; }
</style>
