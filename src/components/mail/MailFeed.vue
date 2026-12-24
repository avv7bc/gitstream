<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useMail, explain } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { dateGroup, shortDate, type MailThread } from "@/utils/mailThreads";
import MailAvatar from "./MailAvatar.vue";
import MailIcon from "./MailIcon.vue";

const emit = defineEmits<{ menu: [e: MouseEvent, t: MailThread]; remove: []; selectAll: [] }>();
const { settingsAccount, accounts, threads, selectedThread, folder, smart, query, accountFilter, syncing, syncErrors, prefs, hasFilters, isMine, accountOf, laneColor, folderLabel,
  openThread, toggleAccount, toggleSmart, toggleStar, toggleUnread, archive, trash, clearSearch, sync, searching, searchError, showTools, checked, selectRow,
  checkedThreads, clearSelection, moveSelection, setFlags } = useMail();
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
const selectedLetters = computed(() => checkedThreads.value.flatMap(x => x.scope));
function choose(e: MouseEvent, x: MailThread) {
  if (e.shiftKey || e.ctrlKey || e.metaKey) selectRow(x, e.shiftKey, e.ctrlKey || e.metaKey);
  else openThread(x);
}
const allChecked = computed(() => !!threads.value.length && checkedThreads.value.length === threads.value.length);
function trashHint(x: MailThread) {
  return t.value.work.groupTrash.replace("{n}", String(x.scope.length));
}
const searchEl = ref<HTMLInputElement | null>(null);
defineExpose({
  focusSearch: () => { searchEl.value?.focus(); searchEl.value?.select(); },
});
</script>

<template>
  <div class="mail-panel mail-feed">
    <div class="panel-title-bar">
      <span class="panel-title">{{ t.feed }}</span><span class="mail-dim mail-ell" :title="folderName">{{ folderName }}</span><span class="mail-grow" />
      <span class="mail-seg">
        <button v-tooltip="t.cozyHint" :class="{ on: prefs.density === 'cozy' }" :aria-pressed="prefs.density === 'cozy'" @click="prefs.density = 'cozy'">{{ t.cozy }}</button>
        <button v-tooltip="t.compactHint" :class="{ on: prefs.density === 'compact' }" :aria-pressed="prefs.density === 'compact'" @click="prefs.density = 'compact'">{{ t.compact }}</button>
      </span>
    </div>
    <div class="mail-feed-tools">
      <div class="mail-line">
      <button class="toolbar-btn icon-only small" role="checkbox" :disabled="!threads.length" :aria-checked="allChecked ? 'true' : checkedThreads.length ? 'mixed' : 'false'"
        v-tooltip="allChecked ? t.work.clear + ' (Esc)' : t.work.selectAll + ' (Ctrl+A)'" :aria-label="t.work.selectAll" aria-keyshortcuts="Control+A" @click="allChecked ? clearSelection() : emit('selectAll')">
        <span class="mail-cb" :class="{ on: checkedThreads.length }"><MailIcon v-if="allChecked" name="check" :size="10" /><template v-else-if="checkedThreads.length">–</template></span>
      </button>
      <label class="mail-search mail-grow">
        <MailIcon name="search" /><input ref="searchEl" v-tooltip="t.work.searchHelp" v-model="query" class="mail-search-input" :placeholder="t.search" :aria-label="t.search" spellcheck="false" @keydown.esc.stop="query = ''; searchEl?.blur()">
        <button v-if="query" class="toolbar-btn icon-only small" v-tooltip="t.clearSearch" :aria-label="t.clearSearch" @click="query = ''"><MailIcon name="x" :size="11" /></button>
      </label>
      <button class="toolbar-btn icon-only small" v-tooltip="t.work.organize" :aria-label="t.work.organize" @click="showTools('smart')"><MailIcon name="settings" /></button>
      </div>
      <div v-if="searchError" class="mail-err">{{ searchError }}</div>
      <div v-if="checkedThreads.length" class="mail-line mail-batch">
        <b class="mail-grow mail-ell" :title="t.work.selected">{{ t.work.selected }} · {{ checkedThreads.length }}</b>
        <button class="toolbar-btn icon-only small" v-tooltip="t.markRead" :aria-label="t.markRead" @click="setFlags(selectedLetters, { unread: false }); clearSelection()"><MailIcon name="open" /></button>
        <button v-if="folder !== 'archive' && folder !== 'drafts'" class="toolbar-btn icon-only small" v-tooltip="t.toArchive" :aria-label="t.toArchive" @click="moveSelection('archive')"><MailIcon name="archive" /></button>
        <button class="toolbar-btn small" v-tooltip="folder === 'trash' ? t.deleteForever : t.trashHint" :aria-label="folder === 'trash' ? t.deleteForever : t.trashHint" @click="emit('remove')"><MailIcon name="trash" />{{ selectedLetters.length }}</button>
        <button class="toolbar-btn icon-only small" v-tooltip="t.work.clear" :aria-label="t.work.clear" @click="clearSelection"><MailIcon name="x" /></button>
      </div>
      <div v-if="accountFilter || smart.size" class="mail-active">
        <button v-for="id in accountFilter ?? []" :key="id" v-tooltip="t.removeFilter" @click="toggleAccount(id)"><span class="mail-ell">{{ accountOf(id)?.name }}</span><MailIcon name="x" :size="10" /></button>
        <button v-for="s in smart" :key="s" v-tooltip="t.removeFilter" @click="toggleSmart(s)">{{ t.smart[s] }}<MailIcon name="x" :size="10" /></button>
      </div>
    </div>
    <div v-for="a in errors" :key="a.id" class="mail-warn" role="alert">
      <MailIcon name="alert" /><div class="mail-grow"><b>{{ a.name }}</b><div>{{ explain(syncErrors.get(a.id)!) }}</div></div>
      <button v-if="a.auth === 'google' && ['oauth', 'auth', 'googleConfig', 'googleAccount'].includes(syncErrors.get(a.id)!.kind)"
        class="btn btn-secondary small" v-tooltip="t.accountSettings" @click="settingsAccount = a.id">{{ t.google.login }}</button>
      <button v-else class="btn btn-secondary small" v-tooltip="syncErrors.get(a.id)!.message" @click="sync(a.id)">{{ t.retry }}</button>
    </div>
    <div ref="listEl" class="mail-scroll" :class="prefs.density" @scroll.passive="onScroll">
      <template v-for="{ x, head } in rows" :key="x.key">
        <div v-if="head" class="mail-group">{{ head }}</div>
        <div
          class="mail-item" :class="{ unread: x.unread, checked: checked.has(x.key), on: x.key === selectedThread?.key }" :aria-current="x.key === selectedThread?.key" role="button" tabindex="-1"
          @click="choose($event, x)" @contextmenu.prevent.stop="emit('menu', $event, x)"
        >
          <span v-if="(accountFilter?.size ?? accounts.length) > 1" class="mail-item-lane" :style="{ background: laneColor(x.account) }" :title="accountOf(x.account)?.name" />
          <button class="mail-pick" :class="{ picking: checkedThreads.length }" role="checkbox" :aria-checked="checked.has(x.key)" :aria-label="t.work.select" v-tooltip="t.work.select" @click.stop="selectRow(x, $event.shiftKey, $event.ctrlKey || $event.metaKey)">
            <MailAvatar :person="other(x)" :size="prefs.density === 'compact' ? 21 : 26" />
            <span class="mail-cb" :class="{ on: checked.has(x.key) }"><MailIcon v-if="checked.has(x.key)" name="check" :size="10" /></span>
          </button>
          <div class="mail-item-main">
            <div class="mail-line"><span class="mail-who mail-ell">{{ names(x) }}</span><span v-if="x.messages.length > 1" class="mail-count">{{ x.messages.length }}</span><time class="mail-date">{{ shortDate(x.last.date, locale) }}</time></div>
            <div class="mail-line">
              <strong v-if="x.messages.some(m => m.role === 'drafts')" class="mail-draft">{{ t.draft }}</strong>
              <span class="mail-subject mail-grow mail-ell">{{ x.last.subject || t.noSubject }}</span>
              <MailIcon v-if="x.attachments" name="clip" :size="13" />
              <MailIcon v-if="x.starred" class="mail-starred" name="star" :size="13" fill />
            </div>
            <div class="mail-snippet mail-ell">{{ x.last.snippet }}</div>
          </div>
          <div v-if="!checkedThreads.length" class="mail-quick" @click.stop>
            <button class="toolbar-btn icon-only small" v-tooltip="x.starred ? t.unstar : t.star" :aria-label="x.starred ? t.unstar : t.star" @click="toggleStar(x)"><MailIcon name="star" :fill="x.starred" /></button>
            <button class="toolbar-btn icon-only small" v-tooltip="x.unread ? t.markRead : t.markUnread" :aria-label="x.unread ? t.markRead : t.markUnread" @click="toggleUnread(x)"><MailIcon :name="x.unread ? 'open' : 'mail'" /></button>
            <button v-if="folder !== 'archive' && folder !== 'drafts'" class="toolbar-btn icon-only small" v-tooltip="t.toArchive" :aria-label="t.toArchive" @click="archive(x)"><MailIcon name="archive" /></button>
            <button v-if="folder !== 'trash'" class="toolbar-btn icon-only small" v-tooltip="trashHint(x)" :aria-label="trashHint(x)" @click="trash(x)"><MailIcon name="trash" /></button>
          </div>
        </div>
      </template>
      <div v-if="!rows.length" class="mail-empty">
        <template v-if="loading && !hasFilters"><span class="mail-spin" /><b>{{ t.loadingLetters }}</b><span>{{ t.loadingLettersText }}</span></template>
        <template v-else-if="searching"><span class="mail-spin" />{{ t.work.searching }}</template>
        <template v-else-if="query || smart.size"><MailIcon name="search" :size="20" /><b>{{ t.nothingFound }}</b><span>{{ t.nothingFoundText }}</span><button class="btn btn-secondary" v-tooltip="t.resetFilters" @click="clearSearch">{{ t.reset }}</button></template>
        <template v-else-if="loading"><span class="mail-spin" /><b>{{ t.loadingLetters }}</b><span>{{ t.loadingLettersText }}</span></template>
        <template v-else><MailIcon name="inbox" :size="20" /><b>{{ t.emptyFolder }}</b><span>{{ t.emptyFolderText }}</span></template>
      </div>
    </div>
  </div>
</template>
