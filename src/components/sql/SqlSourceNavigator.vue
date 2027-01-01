<script setup lang="ts">
import { computed, markRaw, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useSqlLog } from "@/composables/useSqlLog";
import { fetchSqlCatalog } from "@/composables/sqlCatalog";
import { cancelSql, useSqlSources, type SqlNavigationAction, type SqlObject } from "@/composables/useSqlSources";
import { sqlWorkspace } from "@/composables/useSqlWorkspace";
import type { SqlNode } from "@/utils/sourceTree";
import SqlExplorer from "./SqlExplorer.vue";

const props = defineProps<{ node: SqlNode; active: boolean; opened: boolean }>();
const emit = defineEmits<{ navigate: [action: SqlNavigationAction] }>();
const { i18n } = useI18n();
const { sqlTreeFilter, sqlTreeSearch } = useSqlSources();
const view = sqlWorkspace(props.node.id, i18n.value.sql.query);
const log = useSqlLog(props.node.id);
const search = ref<{ term: string; rows: SqlObject[]; more: boolean }>();
const term = computed(() => sqlTreeFilter.value.trim());
const searched = computed(() => !!search.value && search.value.term === term.value);
const filter = computed(() =>
  props.node.name.toLocaleLowerCase().includes(term.value.toLocaleLowerCase()) ? "" : term.value);
let searchRequest: string | undefined;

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
  if (searchRequest) void cancelSql(searchRequest).catch(() => undefined);
  searchRequest = undefined;
}

async function searchObjects(append = false) {
  const query = term.value;
  if (!props.opened || !view.connected || !query) return;
  cancelSearch();
  const request = searchRequest = crypto.randomUUID();
  const prior = append && searched.value ? search.value?.rows ?? [] : [];
  try {
    const result = await fetchSqlCatalog(props.node.profile, { kind: "search", term: query, offset: prior.length }, request);
    if (searchRequest !== request || query !== term.value) return;
    search.value = { term: query, rows: [...prior, ...result.items], more: result.more };
  } catch (error) {
    if (searchRequest === request) log.notify({ kind: "error", title: i18n.value.sql.error, text: String(error) });
  } finally {
    if (searchRequest === request) searchRequest = undefined;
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
  <SqlExplorer :profile="node.profile" :objects="searched ? search!.rows : view.objects" :selected="active ? view.selected : null"
    :filter="filter" :searched="searched" :schema="term ? undefined : view.navigatorSchema"
    :available="view.connected && !view.connectRequest" :loading="!!view.connectRequest || !!view.reconnectAttempt"
    :more="searched ? search!.more : view.moreObjects"
    @create="schema => emit('navigate', { kind: 'create', schema })"
    @edit="object => emit('navigate', { kind: 'edit', object })"
    @table-action="(action, object) => emit('navigate', { kind: 'table', action, object })"
    @preview="object => emit('navigate', { kind: 'preview', object })"
    @pick="object => emit('navigate', { kind: 'pick', object })"
    @refresh="refresh" @connect="connect()" />
</template>
