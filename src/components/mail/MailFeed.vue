<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useMail, explain } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { dateGroup, shortDate, type MailThread } from "@/utils/mailThreads";
import MailAvatar from "./MailAvatar.vue";
import MailGitChip from "./MailGitChip.vue";
import MailIcon from "./MailIcon.vue";

const emit = defineEmits<{ menu: [e: MouseEvent, t: MailThread] }>();
const { settingsAccount, accounts, threads, selectedThread, folder, smart, query, accountFilter, syncing, syncErrors, prefs, hasFilters, isMine, accountOf, laneColor, folderLabel,
  openThread, toggleAccount, toggleSmart, toggleStar, toggleUnread, archive, trash, resetFilters, sync } = useMail();
const { i18n, locale } = useI18n();
const t = computed(() => i18n.value.mail);

const outgoing = computed(() => folder.value === "sent" || folder.value === "drafts");
const folderName = computed(() => {
  const f = folder.value;
  if (typeof f === "string") return f === "inbox" && !accountFilter.value ? t.value.allInboxes : (t.value.folders as Record<string, string>)[f];
  const x = accountOf(f.account)?.folders.find((y) => y.path === f.path);
  return x ? folderLabel(x) : "";
});
const errors = computed(() => accounts.value.filter((a) => syncErrors.value.has(a.id) && (!accountFilter.value || accountFilter.value.has(a.id))));
const loading = computed(() => syncing.value.size > 0);

// Длинную ленту рисуем порциями: следующая — при прокрутке к концу.
const PAGE = 150;
const limit = ref(PAGE);
const listEl = ref<HTMLElement | null>(null);
watch([folder, accountFilter, smart, query], () => { limit.value = PAGE; listEl.value?.scrollTo(0, 0); });
function onScroll() {
  const e = listEl.value;
  if (e && e.scrollTop + e.clientHeight > e.scrollHeight - 600 && limit.value < threads.value.length) limit.value += PAGE;
}
const rows = computed(() => {
  let prev = "";
  return threads.value.slice(0, limit.value).map((x) => {
    const g = dateGroup(x.last.date);
    const head = g !== prev ? t.value.groups[g] : null;
    prev = g;
    return { x, head };
  });
});
watch(() => selectedThread.value?.key, async (k) => {
  if (!k) return;
  const i = threads.value.findIndex((x) => x.key === k);
  if (i >= limit.value) limit.value = i + PAGE;
  await nextTick();
  listEl.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
});

const other = (x: MailThread) => (outgoing.value ? x.last.to[0] : x.messages.find((m) => !isMine(m))?.from) ?? x.last.from;
function names(x: MailThread): string {
  if (outgoing.value) return x.last.to.map((p) => p.name || p.email).join(", ") || t.value.noRecipient;
  const seen = new Map<string, string>();
  for (const m of x.messages) if (m.role !== "drafts") seen.set(m.from.email.toLowerCase(), isMine(m) ? t.value.you : m.from.name || m.from.email);
  const all = [...seen.values()];
  return all.length < 2 ? all[0] ?? "" : all.map((n) => (n.includes("@") ? n : n.split(" ")[0])).join(", ");
}
const gitOf = (x: MailThread) => (x.messages.find((m) => m.git?.pr || m.git?.issue) ?? x.messages.find((m) => m.git))?.git ?? null;
const searchEl = ref<HTMLInputElement | null>(null);
defineExpose({
  focusSearch: () => { searchEl.value?.focus(); searchEl.value?.select(); },
  clearSearchFocus: () => {
    if (document.activeElement !== searchEl.value) return false;
    query.value = "";
    searchEl.value?.blur();
    return true;
  },
});
</script>

<template>
  <div class="mail-panel mail-feed">
    <div class="mail-head">
      <span class="mail-head-title">{{ t.feed }}</span><span class="mail-dim mail-ell">{{ folderName }}</span><span class="mail-grow" />
      <span class="mail-seg">
        <button :class="{ on: prefs.density === 'cozy' }" :aria-pressed="prefs.density === 'cozy'" @click="prefs.density = 'cozy'">{{ t.cozy }}</button>
        <button :class="{ on: prefs.density === 'compact' }" :aria-pressed="prefs.density === 'compact'" @click="prefs.density = 'compact'">{{ t.compact }}</button>
      </span>
    </div>
    <div class="mail-feed-tools">
      <label class="mail-search" :title="t.searchHint">
        <MailIcon name="search" /><input ref="searchEl" v-model="query" class="mail-input" :placeholder="t.search" :aria-label="t.search" spellcheck="false" @keydown.esc.stop="query = ''; searchEl?.blur()">
        <button v-if="query" class="mail-btn ghost icon small" :aria-label="t.clearSearch" @click="query = ''"><MailIcon name="x" :size="11" /></button>
      </label>
      <div v-if="accountFilter || smart.size" class="mail-active">
        <button v-for="id in accountFilter ?? []" :key="id" :title="t.removeFilter" @click="toggleAccount(id)">{{ accountOf(id)?.name }}<MailIcon name="x" :size="10" /></button>
        <button v-for="s in smart" :key="s" :title="t.removeFilter" @click="toggleSmart(s)">{{ t.smart[s] }}<MailIcon name="x" :size="10" /></button>
      </div>
    </div>
    <div v-for="a in errors" :key="a.id" class="mail-warn" role="alert">
      <MailIcon name="alert" /><div class="mail-grow"><b>{{ a.name }}</b><div>{{ explain(syncErrors.get(a.id)!) }}</div></div>
      <button v-if="a.auth === 'google' && ['oauth', 'auth', 'googleConfig', 'googleAccount'].includes(syncErrors.get(a.id)!.kind)"
        class="mail-btn small" :title="t.accountSettings" @click="settingsAccount = a.id">{{ t.google.login }}</button>
      <button v-else class="mail-btn small" :title="syncErrors.get(a.id)!.message" @click="sync(a.id)">{{ t.retry }}</button>
    </div>
    <div ref="listEl" class="mail-scroll" :class="prefs.density" @scroll.passive="onScroll">
      <template v-for="{ x, head } in rows" :key="x.key">
        <div v-if="head" class="mail-group">{{ head }}</div>
        <div
          class="mail-item" :class="{ unread: x.unread, on: x.key === selectedThread?.key }" :aria-current="x.key === selectedThread?.key" role="button" tabindex="-1"
          @click="openThread(x)" @contextmenu.prevent.stop="emit('menu', $event, x)"
        >
          <span class="mail-item-lane" :style="{ background: laneColor(x.account) }" :title="accountOf(x.account)?.name" />
          <MailAvatar :person="other(x)" :size="prefs.density === 'compact' ? 22 : 32" />
          <div class="mail-item-main">
            <div class="mail-line"><span class="mail-who mail-ell">{{ names(x) }}</span><span v-if="x.messages.length > 1" class="mail-count">{{ x.messages.length }}</span><time class="mail-date">{{ shortDate(x.last.date, locale) }}</time></div>
            <div class="mail-subject mail-ell">{{ x.last.subject || t.noSubject }}</div>
            <div class="mail-snippet mail-ell">{{ x.last.snippet }}</div>
            <div v-if="gitOf(x) || x.attachments || x.starred" class="mail-line mail-tags">
              <MailGitChip v-if="gitOf(x)" :git="gitOf(x)!" /><span class="mail-grow" /><MailIcon v-if="x.attachments" name="clip" :size="12" /><MailIcon v-if="x.starred" class="mail-starred" name="star" :size="12" fill />
            </div>
          </div>
          <div class="mail-quick" @click.stop>
            <button class="mail-btn ghost icon small" :title="x.starred ? t.unstar : t.star" :aria-label="x.starred ? t.unstar : t.star" @click="toggleStar(x)"><MailIcon name="star" :fill="x.starred" /></button>
            <button class="mail-btn ghost icon small" :title="t.readUnread" :aria-label="t.readUnread" @click="toggleUnread(x)"><MailIcon :name="x.unread ? 'open' : 'mail'" /></button>
            <button v-if="folder !== 'archive' && folder !== 'drafts'" class="mail-btn ghost icon small" :title="t.toArchive" :aria-label="t.toArchive" @click="archive(x)"><MailIcon name="archive" /></button>
            <button v-if="folder !== 'trash'" class="mail-btn ghost icon small" :title="t.toTrash" :aria-label="t.toTrash" @click="trash(x)"><MailIcon name="trash" /></button>
          </div>
        </div>
      </template>
      <div v-if="!rows.length" class="mail-empty">
        <template v-if="loading && !hasFilters"><span class="mail-spin" /><b>{{ t.loadingLetters }}</b><span>{{ t.loadingLettersText }}</span></template>
        <template v-else-if="query || smart.size"><MailIcon name="search" :size="20" /><b>{{ t.nothingFound }}</b><span>{{ t.nothingFoundText }}</span><button class="mail-btn" @click="resetFilters">{{ t.reset }}</button></template>
        <template v-else-if="loading"><span class="mail-spin" /><b>{{ t.loadingLetters }}</b><span>{{ t.loadingLettersText }}</span></template>
        <template v-else><MailIcon name="inbox" :size="20" /><b>{{ t.emptyFolder }}</b><span>{{ t.emptyFolderText }}</span></template>
      </div>
    </div>
  </div>
</template>
