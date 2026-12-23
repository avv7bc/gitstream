<script setup lang="ts">
// Ящики, папки и фильтры ленты.
import { computed, ref } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { buildThreads, matchSmart, SMART_FILTERS, type SmartFilter } from "@/utils/mailThreads";
import MailIcon, { type MailIconName } from "./MailIcon.vue";

const { wizardOpen, settingsAccount, accounts, messages, accountFilter, folder, smart, unreadBy, hasFilters, myEmails, laneColor, folderLabel, toggleAccount, toggleSmart, openFolder, resetFilters } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);

const ROLES = ["inbox", "sent", "drafts", "archive", "spam", "trash"] as const;
const SMART_ICON: Record<SmartFilter, MailIconName> = { unread: "mail", starred: "star", attachments: "clip", git: "branch", answer: "reply", people: "user", bots: "bell" };
const closed = ref(new Set<string>());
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
  const f = folder.value;
  const list = buildThreads(messages.value, (m) => (typeof f === "string" ? m.role === f && accountOn(m.account) : m.account === f.account && m.folder === f.path));
  return Object.fromEntries(SMART_FILTERS.map((s) => [s, list.filter((x) => matchSmart(x, s, myEmails.value)).length])) as Record<SmartFilter, number>;
});
const custom = computed(() => accounts.value.flatMap((a) => a.folders.filter((f) => f.role === "custom").map((f) => ({ account: a.id, folder: f }))));
</script>

<template>
  <div class="mail-panel mail-filters">
    <div class="mail-head">
      <span class="mail-head-title">{{ t.filters }}</span>
      <button v-if="hasFilters" class="mail-btn ghost small" @click="resetFilters">{{ t.reset }}</button>
      <span class="mail-grow" />
      <button class="mail-btn ghost small icon" :title="t.addAccount" :aria-label="t.addAccount" @click="wizardOpen = true"><MailIcon name="plus" /></button>
    </div>
    <div class="mail-scroll">
      <button class="mail-sec" :aria-expanded="!closed.has('acc')" @click="toggle('acc')"><MailIcon :name="closed.has('acc') ? 'right' : 'down'" :size="11" />{{ t.filterAccounts }}</button>
      <template v-if="!closed.has('acc')">
        <div v-for="a in accounts" :key="a.id" class="mail-line">
          <button class="mail-row mail-grow" role="checkbox" :aria-checked="accountOn(a.id)" :title="a.email" @click="toggleAccount(a.id)">
            <span class="mail-cb" :class="{ on: accountOn(a.id) }"><MailIcon v-if="accountOn(a.id)" name="check" :size="10" /></span>
            <span class="mail-dot" :style="{ background: laneColor(a.id) }" /><span class="mail-ell">{{ a.name }}</span>
            <span v-if="unreadBy.get(a.id)" class="mail-count">{{ unreadBy.get(a.id) }}</span>
          </button>
          <button class="mail-btn ghost icon small" :title="t.accountSettings" :aria-label="t.accountSettings + ' ' + a.email" @click="settingsAccount = a.id"><MailIcon name="settings" /></button>
        </div>
      </template>
      <button class="mail-sec" :aria-expanded="!closed.has('fold')" @click="toggle('fold')"><MailIcon :name="closed.has('fold') ? 'right' : 'down'" :size="11" />{{ t.filterFolders }}</button>
      <template v-if="!closed.has('fold')">
        <button v-for="r in ROLES" :key="r" class="mail-row" :class="{ on: folder === r }" :aria-current="folder === r" @click="openFolder(r)">
          <MailIcon :name="r" /><span class="mail-ell">{{ t.folders[r] }}</span><span v-if="count(r)" class="mail-count" :class="{ accent: r === 'inbox' }">{{ count(r) }}</span>
        </button>
      </template>
      <button class="mail-sec" :aria-expanded="!closed.has('smart')" @click="toggle('smart')"><MailIcon :name="closed.has('smart') ? 'right' : 'down'" :size="11" />{{ t.filterSmart }}</button>
      <template v-if="!closed.has('smart')">
        <button v-for="s in SMART_FILTERS" :key="s" class="mail-row" role="checkbox" :aria-checked="smart.has(s)" @click="toggleSmart(s)">
          <span class="mail-cb" :class="{ on: smart.has(s) }"><MailIcon v-if="smart.has(s)" name="check" :size="10" /></span>
          <MailIcon :name="SMART_ICON[s]" /><span class="mail-ell">{{ t.smart[s] }}</span><span class="mail-count">{{ smartCount[s] }}</span>
        </button>
      </template>
      <template v-if="custom.length">
        <button class="mail-sec" :aria-expanded="!closed.has('custom')" @click="toggle('custom')"><MailIcon :name="closed.has('custom') ? 'right' : 'down'" :size="11" />{{ t.filterCustom }}</button>
        <template v-if="!closed.has('custom')">
          <button
            v-for="c in custom" :key="c.account + c.folder.path" class="mail-row"
            :class="{ on: typeof folder !== 'string' && folder.account === c.account && folder.path === c.folder.path }"
            @click="openFolder({ account: c.account, path: c.folder.path })"
          >
            <span class="mail-dot" :style="{ background: laneColor(c.account) }" /><span class="mail-ell" :title="c.folder.name">{{ folderLabel(c.folder) }}</span>
          </button>
        </template>
      </template>
    </div>
  </div>
</template>
