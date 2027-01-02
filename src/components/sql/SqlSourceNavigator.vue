<script setup lang="ts">
import { computed, markRaw, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useSqlLog } from "@/composables/useSqlLog";
import { fetchSqlCatalog } from "@/composables/sqlCatalog";
import { cancelSql, useSqlSources, type SqlNavigationAction, type SqlObject } from "@/composables/useSqlSources";
import { sqlConnectionRetrying, sqlWorkspace } from "@/composables/useSqlWorkspace";
import type { SqlNode } from "@/utils/sourceTree";
import MailIcon from "@/components/mail/MailIcon.vue";
import LoadingSpinner from "@/components/LoadingSpinner.vue";
import { objectKey } from "@/utils/sqlStudio";
import SqlExplorer from "./SqlExplorer.vue";

const props = defineProps<{ node: SqlNode; active: boolean; opened: boolean; actionsId: string }>();
const emit = defineEmits<{ navigate: [action: SqlNavigationAction] }>();
const { i18n } = useI18n();
const { sqlTreeFilter, sqlTreeSearch } = useSqlSources();
const view = sqlWorkspace(props.node.id, i18n.value.sql.query);
const log = useSqlLog(props.node.id);
const actionsTarget = computed(() => `#${CSS.escape(props.actionsId)}`);
const available = computed(() => view.connected && !view.connectRequest);
const loading = computed(() => !!view.connectRequest || (props.active && sqlConnectionRetrying(view)));
const pendingPreviews = computed(() => new Set(view.tabs.flatMap(tab => tab.pending && tab.preview ? [objectKey(tab.preview)] : [])));
const search = ref<{ term: string; rows: SqlObject[]; more: boolean }>();
const term = computed(() => sqlTreeFilter.value.trim());
const schema = computed(() => term.value ? undefined : view.navigatorSchema);
const searched = computed(() => !!search.value && search.value.term === term.value);
const filter = computed(() =>
  props.node.name.toLocaleLowerCase().includes(term.value.toLocaleLowerCase()) ? "" : term.value);
const searchRequest = ref<string>();

async function connect(append = false) {
  if (view.connectRequest) return;
  const request = crypto.randomUUID();
  view.connectRequest = request;
  view.statusError = "";
  try {
    const prior = append ? view.objects : [];
    const result = await fetchSqlCatalog(props.node.profile, {
      kind: "objects", offset: prior.length,
      createIfMissing: !view.connected && props.node.profile.createIfMissing,
    }, request);
    if (view.connectRequest !== request) return;
    view.objects = markRaw([...prior, ...result.items]);
    view.moreObjects = result.more;
    view.connected = true;
    view.reconnectAttempt = 0;
  } catch (error) {
    if (view.connectRequest !== request) return;
    view.statusError = String(error);
    if (!append) view.connected = false;
    log.notify({ kind: "error", title: i18n.value.sql.error, text: view.statusError });
  } finally {
    if (view.connectRequest === request) view.connectRequest = null;
  }
}

function ensureCatalog() {
  if (props.opened && !view.connected && !view.statusError && !view.connectRequest) void connect();
}
onMounted(ensureCatalog);
watch(() => props.opened, ensureCatalog);

function cancelSearch() {
  if (searchRequest.value) void cancelSql(searchRequest.value).catch(() => undefined);
  searchRequest.value = undefined;
}

async function searchObjects(append = false) {
  const query = term.value;
  if (!props.opened || !view.connected || !query) return;
  cancelSearch();
  const request = searchRequest.value = crypto.randomUUID();
  const prior = append && searched.value ? search.value?.rows ?? [] : [];
  try {
    const result = await fetchSqlCatalog(props.node.profile, { kind: "search", term: query, offset: prior.length }, request);
    if (searchRequest.value !== request || query !== term.value) return;
    search.value = { term: query, rows: [...prior, ...result.items], more: result.more };
  } catch (error) {
    if (searchRequest.value === request) log.notify({ kind: "error", title: i18n.value.sql.error, text: String(error) });
  } finally {
    if (searchRequest.value === request) searchRequest.value = undefined;
  }
}

watch(sqlTreeSearch, () => { void searchObjects(); });
watch(term, () => { cancelSearch(); search.value = undefined; });
watch(() => view.connected, online => { if (!online) { cancelSearch(); search.value = undefined; } });
onUnmounted(cancelSearch);

function refresh(append: boolean) {
  if (searched.value) return searchObjects(append);
  return connect(append);
}
</script>

<template>
  <Teleport defer :to="actionsTarget">
    <button v-if="!node.profile.readOnly" type="button" class="toolbar-btn sql-source-action studio-create" :disabled="!available"
      v-tooltip="i18n.studio.create" :aria-label="i18n.studio.create" @click="emit('navigate', { kind: 'create', schema })">
      <MailIcon name="plus" />
    </button>
    <button v-if="available || loading" type="button" class="toolbar-btn sql-source-action sql-refresh" :disabled="loading"
      v-tooltip="i18n.sql.refresh" :aria-label="i18n.sql.refresh" @click="refresh(false)">
      <LoadingSpinner v-if="searchRequest" :label="i18n.sql.running" />
      <MailIcon v-else name="refresh" />
    </button>
    <button v-else type="button" class="toolbar-btn sql-connect-tree" v-tooltip="i18n.sql.connect" @click="connect()">
      {{ i18n.sql.connect }}
    </button>
  </Teleport>
  <SqlExplorer :profile="node.profile" :objects="searched ? search!.rows : view.objects" :selected="active ? view.selected : null"
    :filter="filter" :searched="searched" :schema="schema" :available="available"
    :inspecting="view.columnRequest ? view.selected : null" :section="view.section" :pending-previews="pendingPreviews"
    :more="searched ? search!.more : view.moreObjects"
    @create="schema => emit('navigate', { kind: 'create', schema })"
    @edit="object => emit('navigate', { kind: 'edit', object })"
    @table-action="(action, object) => emit('navigate', { kind: 'table', action, object })"
    @preview="object => emit('navigate', { kind: 'preview', object })"
    @pick="object => emit('navigate', { kind: 'pick', object })"
    @refresh="refresh" />
</template>

<style scoped>
.sql-source-action {
  flex: 0 0 22px;
  height: 20px;
  justify-content: center;
  padding: 0;
}
.sql-connect-tree {
  display: block;
  min-width: 0;
  height: 20px;
  padding: 0 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
