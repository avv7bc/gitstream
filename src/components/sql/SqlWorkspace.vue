<script setup lang="ts">
import { computed, markRaw, nextTick, onMounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useSqlLog } from "@/composables/useSqlLog";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, disconnectSql, executeSql, sqlEngineNames, useSqlSources, type SqlObject, type SqlRows } from "@/composables/useSqlSources";
import { monitorSqlConnection, resetSqlConnection, makeSqlTab, sqlWorkspace, writeSavedSql, type SavedSql, type SqlTab } from "@/composables/useSqlWorkspace";
import { sqlCsv } from "@/utils/sqlRows";
import type { SqlNode } from "@/utils/sourceTree";
import MailIcon from "@/components/mail/MailIcon.vue";
import SqlEditor from "./SqlEditor.vue";
import SqlResultTable from "./SqlResultTable.vue";
import SqlLog from "./SqlLog.vue";

const props = defineProps<{ node: SqlNode }>();
const { i18n } = useI18n();
const { sqlSettings } = useSqlSources();
const log = useSqlLog(props.node.id);
const view = sqlWorkspace(props.node.id, i18n.value.sql.query);
const { failed, restored, retrying, connectionError } = monitorSqlConnection(view, () => props.node);
const activeTab = computed(() => view.tabs.find(tab => tab.id === view.current) ?? view.tabs[0]);
const editor = ref<InstanceType<typeof SqlEditor>>();
const queryTabs = ref<HTMLElement>();
const objectFilter = ref("");
const layoutKey = "gitstream:sql-layout";
type Layout = "stack" | "side" | "tabs";
const storedLayout = localStorage.getItem(layoutKey);
const layout = ref<Layout>(storedLayout === "side" || storedLayout === "tabs" ? storedLayout : "stack");
const editorPage = ref<"editor" | "results">("editor");
const resultPage = ref<"rows" | "structure" | "log">("rows");
const libraries = ["saved", "history"] as const;
const library = ref<typeof libraries[number] | null>(null);
const queryName = ref("");
const saveNameOpen = ref(false);
function reportError(error: unknown) {
  log.notify({ kind: "error", title: i18n.value.sql.error, text: String(error) });
}
const disconnecting = ref(false);
const available = computed(() => view.connected && !view.connectRequest);
const objectGroups = computed(() => {
  const match = objectFilter.value.trim().toLocaleLowerCase();
  const grouped = new Map<string, SqlObject[]>();
  for (const object of view.objects) {
    if (match && ![object.schema, object.name].some(value => value.toLocaleLowerCase().includes(match))) continue;
    const group = grouped.get(object.schema) ?? [];
    group.push(object);
    grouped.set(object.schema, group);
  }
  return grouped;
});
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const qualifiedName = (object: SqlObject) => [object.schema, object.name].map(identifier).join(".");
const objectKey = (object: SqlObject) => JSON.stringify([object.schema, object.name]);
const selectedKey = computed(() => view.selected && objectKey(view.selected));
const completion = computed(() => {
  const objects: Record<string, string[]> = Object.create(null);
  for (const item of view.objects) {
    const fields = objectKey(item) === selectedKey.value ? (view.columns?.rows ?? []).flatMap(row => row[0] ?? []) : [];
    objects[item.schema + "." + item.name] = fields;
    if (!(item.name in objects) || fields.length) objects[item.name] = fields;
  }
  return objects;
});
const location = computed(() => {
  const profile = props.node.profile;
  const target = profile.engine === "sqlite" ? profile.path : profile.host + ":" + profile.port + "/" + profile.database;
  return profile.ssh ? target + " · SSH " + profile.ssh.host : target;
});

function revealQuery() {
  queryTabs.value?.querySelector(".sql-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

watch([() => activeTab.value.id, () => activeTab.value.name], revealQuery, { flush: "post" });
watch(layout, value => localStorage.setItem(layoutKey, value));
watch(() => view.selected, selected => {
  if (!selected && resultPage.value === "structure") resultPage.value = "rows";
});
onMounted(() => {
  revealQuery();
  if (!view.connected && !view.connectRequest && !view.statusError) void connect();
});

async function connect(append = false) {
  if (view.connectRequest || disconnecting.value) return;
  const request = crypto.randomUUID();
  view.connectRequest = request;
  view.statusError = "";
  try {
    const refreshing = view.connected;
    const objects = append ? view.objects.slice() : [];
    let more = false;
    do {
      const response = await executeSql(props.node.profile, {
        kind: "objects", offset: objects.length,
        createIfMissing: !refreshing && props.node.profile.createIfMissing,
      }, request);
      if (view.connectRequest !== request) return;
      const previous = objects.length;
      for (const [schema, name, kind] of response.rows) {
        if (schema != null && name != null) objects.push({ schema, name, kind: kind ?? "" });
      }
      more = response.truncated && objects.length > previous;
    } while (more && objects.length < view.objects.length);
    view.objects = markRaw(objects);
    view.moreObjects = more;
    if (!view.reconnectAttempt) {
      log.record({ kind: "success", title: refreshing ? i18n.value.sql.refreshed : i18n.value.sql.databaseConnected, summary: props.node.name });
    }
    restored();
    if (view.selected && !append) {
      const current = view.objects.find(object => objectKey(object) === selectedKey.value);
      clearSelection();
      if (current) void loadColumns(current);
    }
  } catch (error) {
    if (view.connectRequest === request) {
      if (failed(error)) return;
      view.statusError = String(error);
      connectionError(view.statusError);
      if (!append) {
        clearSelection();
        view.objects = [];
        view.moreObjects = false;
        view.connected = false;
      }
    }
  } finally {
    if (view.connectRequest === request) view.connectRequest = null;
  }
}

async function disconnect() {
  if (disconnecting.value) return;
  disconnecting.value = true;
  resetSqlConnection(props.node.id);
  try {
    await disconnectSql(props.node.id);
    log.record({ title: i18n.value.sql.offline, summary: props.node.name });
  } catch (error) {
    reportError(error);
  } finally {
    disconnecting.value = false;
  }
}

function clearSelection() {
  if (view.columnRequest) void cancelSql(view.columnRequest).catch(() => undefined);
  view.columnRequest = null;
  view.selected = null;
  view.columns = null;
}

function pickObject(object: SqlObject) {
  resultPage.value = "structure";
  if (layout.value === "tabs") editorPage.value = "results";
  if (selectedKey.value === objectKey(object) && (view.columnRequest || view.columns)) return;
  clearSelection();
  void loadColumns(object);
}

async function loadColumns(object: SqlObject) {
  const request = crypto.randomUUID();
  view.columnRequest = request;
  view.selected = object;
  try {
    const columns = await executeSql(props.node.profile, { kind: "columns", schema: object.schema, table: object.name }, request);
    if (view.columnRequest === request) {
      view.columns = markRaw(columns);
      if (columns.truncated) log.notify({ kind: "warning", title: i18n.value.sql.limited });
    }
  } catch (error) {
    if (view.columnRequest === request && !failed(error)) reportError(error);
  } finally {
    if (view.columnRequest === request) view.columnRequest = null;
  }
}

function newTab(name?: string, sql?: string) {
  const tab = makeSqlTab(name ?? i18n.value.sql.query + " " + (view.tabs.length + 1), sql);
  view.tabs.push(tab);
  view.current = tab.id;
  resultPage.value = "rows";
  saveNameOpen.value = false;
  editorPage.value = "editor";
  return activeTab.value;
}

function closeTab(tab: SqlTab) {
  const index = view.tabs.indexOf(tab);
  if (tab.pending) void cancelSql(tab.pending).catch(() => undefined);
  tab.pending = null;
  view.tabs.splice(index, 1);
  if (!view.tabs.length) {
    newTab();
  } else if (view.current === tab.id) {
    view.current = view.tabs[Math.min(index, view.tabs.length - 1)].id;
  }
}

function preview() {
  if (!view.selected || !available.value) return;
  const tab = newTab(view.selected.name, "SELECT * FROM " + qualifiedName(view.selected) + " LIMIT 100;");
  void run(tab.sql, tab);
}

async function run(sql: string, tab = activeTab.value) {
  if (!available.value || !sql.trim() || tab.pending) return;
  const request = crypto.randomUUID();
  tab.pending = request;
  if (tab.id === view.current && resultPage.value !== "log") resultPage.value = "rows";
  const started = performance.now();
  try {
    const result = await executeSql(props.node.profile, { kind: "query", sql }, request);
    if (tab.pending === request) {
      tab.result = markRaw(result);
      log.queryResult(result, performance.now() - started);
    }
  } catch (error) {
    if (tab.pending === request) {
      if (!failed(error, true)) reportError(error);
      tab.result = null;
    }
  } finally {
    if (tab.pending === request) {
      view.history.unshift({ name: sql.trim().split("\n")[0].slice(0, 100), sql });
      view.history.splice(50);
      tab.pending = null;
      if (tab.id === view.current && layout.value === "tabs") editorPage.value = "results";
    }
  }
}

function cancel() {
  const tab = activeTab.value;
  if (!tab.pending) return;
  void cancelSql(tab.pending)
    .then(() => log.notify({ title: i18n.value.sql.cancelled }))
    .catch(reportError);
  tab.pending = null;
  tab.result = null;
}

function beginSave() {
  queryName.value = activeTab.value.name;
  saveNameOpen.value = true;
}

function storeQuery() {
  const name = queryName.value.trim();
  if (!name || !activeTab.value.sql.trim()) return;
  const queries = [{ name, sql: activeTab.value.sql }, ...view.saved.filter(item => item.name !== name)];
  try {
    writeSavedSql(props.node.id, queries);
    view.saved = queries;
    activeTab.value.name = name;
    saveNameOpen.value = false;
    library.value = "saved";
    log.record({ kind: "success", title: i18n.value.sql.querySaved, summary: name });
  } catch (error) {
    reportError(error);
  }
}

function deleteSaved(item: SavedSql) {
  const queries = view.saved.filter(entry => entry !== item);
  try {
    writeSavedSql(props.node.id, queries);
    view.saved = queries;
    log.record({ title: i18n.value.sql.queryDeleted, summary: item.name });
  } catch (error) {
    reportError(error);
  }
}

async function exportCsv(rows: SqlRows["rows"]) {
  const result = activeTab.value.result;
  if (!result?.columns.length) return;
  try {
    const path = await save({ defaultPath: "query.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    const contents = sqlCsv(result.columns.map(column => column.name), rows);
    await invoke("sql_write_csv", { path, contents });
    log.record({ kind: "success", title: i18n.value.sql.exported, summary: i18n.value.sql.rows.replace("{n}", String(rows.length)) });
  } catch (error) {
    reportError(error);
  }
}

async function createQuery(item?: SavedSql) {
  newTab(item?.name, item?.sql);
  await nextTick();
  editor.value?.focus();
}
</script>

<template>
  <section class="sql-workspace" aria-label="SQL Manager">
    <div class="panel-title-bar sql-title">
      <MailIcon name="database" :size="15" />
      <span class="panel-title">SQL Manager</span>
      <span class="sql-source-name" :title="node.name">{{ node.name }}</span>
      <select v-model="layout" class="sql-field" :aria-label="i18n.sql.layout">
        <option value="stack">{{ i18n.sql.stack }}</option>
        <option value="side">{{ i18n.sql.side }}</option>
        <option value="tabs">{{ i18n.sql.tabs }}</option>
      </select>
    </div>
    <div class="sql-profile">
      <span :title="location">{{ sqlEngineNames[node.profile.engine] }} · {{ location }}</span>
      <span v-if="node.profile.readOnly" class="sql-read-only">{{ i18n.sql.readOnly }}</span>
      <span class="sql-status" :class="{ connected: view.connected }" role="status">
        {{ retrying ? i18n.sql.reconnecting.replace("{n}", String(view.reconnectAttempt))
          : view.connectRequest ? i18n.sql.testing : view.connected ? i18n.sql.connected : i18n.sql.offline }}
      </span>
      <div class="sql-profile-actions">
        <button v-if="view.connected || view.connectRequest || retrying" class="btn btn-secondary" @click="disconnect">{{ i18n.sql.disconnect }}</button>
        <button v-else class="btn btn-secondary" :disabled="disconnecting" @click="connect()">{{ i18n.sql.connect }}</button>
        <button class="btn btn-secondary" @click="sqlSettings = { node }"><MailIcon name="settings" />{{ i18n.sql.settings }}</button>
      </div>
    </div>

    <Teleport to="#sql-navigator" defer>
      <aside class="sql-objects sidebar-tree" :aria-label="i18n.sql.objects">
        <div class="panel-title-bar">
          <span class="panel-title">{{ i18n.sql.objects }}</span>
          <button class="toolbar-btn" :disabled="!!view.connectRequest || retrying" :title="i18n.sql.refresh" :aria-label="i18n.sql.refresh" @click="connect()"><MailIcon name="fetch" /></button>
        </div>
        <input v-model="objectFilter" class="sql-field" :placeholder="i18n.sql.searchObjects" :aria-label="i18n.sql.searchObjects" />
        <div class="sections sql-object-list" v-memo="[objectGroups, selectedKey, available, view.connectRequest, i18n.sql.noObjects]">
          <details v-for="[schema, objects] in objectGroups" :key="schema" class="section" open>
            <summary class="section-header">
              <MailIcon name="right" class="chevron" :size="12" />
              <span class="sql-object-name" :title="schema">{{ schema }}</span>
              <span class="section-count">{{ objects.length }}</span>
            </summary>
            <div class="section-items">
              <button v-for="object in objects" :key="objectKey(object)" class="sidebar-item"
                :class="{ selected: selectedKey === objectKey(object) }" :aria-pressed="selectedKey === objectKey(object)"
                :title="object.name + ' · ' + object.kind" :disabled="!available" @click="pickObject(object)" @dblclick="preview">
                <MailIcon name="list" /><span class="sql-object-name">{{ object.name }}</span>
              </button>
            </div>
          </details>
          <p v-if="!objectGroups.size && !view.connectRequest" class="sql-hint">{{ i18n.sql.noObjects }}</p>
        </div>
        <button v-if="view.moreObjects" class="toolbar-btn sql-load-more" :disabled="!available" @click="connect(true)">{{ i18n.sql.loadMore }}</button>
        <button v-if="view.selected" class="toolbar-btn sql-preview" :disabled="!available" @click="preview">{{ i18n.sql.preview }}</button>
      </aside>
    </Teleport>

    <div class="sql-work-area" :class="'sql-layout-' + layout">
      <div class="panel-title-bar sql-query-tabs" :aria-label="i18n.sql.editor">
        <div ref="queryTabs" class="panel-tabs">
          <div v-for="tab in view.tabs" :key="tab.id" class="panel-tab sql-tab" :class="{ active: tab.id === activeTab.id }">
            <button :title="tab.name" :aria-pressed="tab.id === activeTab.id" @click="view.current = tab.id; editorPage = 'editor'; resultPage = 'rows'; saveNameOpen = false">{{ tab.name }}</button>
            <button :aria-label="i18n.toast.close + ' ' + tab.name" @click="closeTab(tab)">×</button>
          </div>
        </div>
        <button class="toolbar-btn" :aria-label="i18n.sql.newQuery" :title="i18n.sql.newQuery" @click="createQuery()"><MailIcon name="plus" /></button>
        <div class="sql-library-tabs">
          <button v-for="kind in libraries" :key="kind" class="toolbar-btn"
            :aria-label="i18n.sql[kind]" :title="i18n.sql[kind]" :aria-pressed="library === kind" @click="library = library === kind ? null : kind">
            <MailIcon :name="kind === 'saved' ? 'star' : 'history'" /><span>{{ i18n.sql[kind] }}</span>
          </button>
        </div>
      </div>
      <div v-if="library" class="sql-library">
        <div v-for="(item, index) in library === 'saved' ? view.saved : view.history" :key="index" class="sql-library-item">
          <button class="toolbar-btn" @click="createQuery(item)">{{ item.name }}</button>
          <button v-if="library === 'saved'" class="toolbar-btn" :aria-label="i18n.repos.delete + ' ' + item.name" @click="deleteSaved(item)"><MailIcon name="trash" /></button>
        </div>
        <p v-if="!(library === 'saved' ? view.saved : view.history).length" class="sql-hint">{{ i18n.sql.noQueries }}</p>
      </div>
      <div v-if="layout === 'tabs'" class="panel-title-bar">
        <div class="panel-tabs">
          <button class="panel-tab" :class="{ active: editorPage === 'editor' }" :aria-pressed="editorPage === 'editor'" @click="editorPage = 'editor'">{{ i18n.sql.editor }}</button>
          <button class="panel-tab" :class="{ active: editorPage === 'results' }" :aria-pressed="editorPage === 'results'" @click="editorPage = 'results'">{{ i18n.sql.results }}</button>
        </div>
      </div>

      <div class="sql-panes">
        <div v-show="layout !== 'tabs' || editorPage === 'editor'" class="sql-editor-pane">
          <div class="sql-strip">
            <button v-if="activeTab.pending" class="btn btn-secondary" @click="cancel">{{ i18n.sql.cancel }}</button>
            <button v-else class="btn btn-primary" :disabled="!available || !activeTab.sql.trim()" title="Ctrl / ⌘ + Enter" @click="editor?.run()">▶ {{ i18n.sql.run }}</button>
            <button class="toolbar-btn" :disabled="!activeTab.sql.trim()" @click="beginSave">{{ i18n.sql.saveQuery }}</button>
          </div>
          <form v-if="saveNameOpen" class="sql-strip sql-name-form" @submit.prevent="storeQuery">
            <input v-model="queryName" class="sql-field" :placeholder="i18n.sql.queryName" :aria-label="i18n.sql.queryName" required />
            <button type="submit" class="btn btn-primary">{{ i18n.mail.save }}</button>
            <button type="button" class="btn btn-secondary" @click="saveNameOpen = false">{{ i18n.dialog.confirm.cancel }}</button>
          </form>
          <SqlEditor :key="activeTab.id" ref="editor" v-model="activeTab.sql" :engine="node.profile.engine" :title="i18n.sql.editor"
            :schema="completion" @run="run" />
        </div>
        <div v-show="layout !== 'tabs' || editorPage === 'results'" class="sql-result-pane">
          <div class="panel-title-bar">
            <div class="panel-tabs">
              <button class="panel-tab" :class="{ active: resultPage === 'rows' }" :aria-pressed="resultPage === 'rows'" @click="resultPage = 'rows'">{{ i18n.sql.results }}</button>
              <button class="panel-tab" :class="{ active: resultPage === 'structure' }" :aria-pressed="resultPage === 'structure'" :disabled="!view.selected" @click="resultPage = 'structure'">{{ i18n.sql.structure }}</button>
              <button class="panel-tab" :class="{ active: resultPage === 'log' }" :aria-pressed="resultPage === 'log'" @click="resultPage = 'log'">{{ i18n.sql.log }}</button>
            </div>
            <button v-if="resultPage === 'log' && log.entries.length" class="toolbar-btn sql-clear-log"
              :title="i18n.sql.clearLog" :aria-label="i18n.sql.clearLog" @click="log.clear"><MailIcon name="trash" /></button>
            <span v-if="view.selected && resultPage === 'structure'" class="sql-object-name">{{ view.selected.schema }}.{{ view.selected.name }}</span>
          </div>
          <SqlLog v-if="resultPage === 'log'" :entries="log.entries" />
          <template v-else-if="resultPage === 'structure'">
            <p v-if="view.columnRequest" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
            <SqlResultTable v-else-if="view.columns" :result="view.columns" structure />
          </template>
          <template v-else>
            <p v-if="activeTab.pending" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
            <SqlResultTable v-else-if="activeTab.result" :result="activeTab.result" @export="exportCsv" />
            <p v-else class="sql-hint">{{ i18n.sql.noResult }}</p>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sql-workspace, .sql-objects, .sql-work-area, .sql-editor-pane, .sql-result-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.sql-workspace, .sql-objects {
  flex: 1;
  height: 100%;
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  overflow: hidden;
}
.sql-workspace { background: var(--bg-primary); container-type: inline-size; }
.sql-work-area { flex: 1; }
.sql-title { gap: 6px; }
.sql-title .mi, .sql-object-list .selected .mi { color: var(--accent); }
.sql-title .panel-title { flex-shrink: 0; white-space: nowrap; }
.sql-title select { margin-left: auto; max-width: 50%; }
.sql-source-name, .sql-object-name, .sql-objects .panel-title, .sql-profile > span:first-child,
.sql-tab button:first-child, .sql-library-item button:first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sql-source-name, .sql-object-list .mi { color: var(--text-secondary); }
.sql-profile, .sql-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
}
.sql-profile { gap: 6px 10px; color: var(--text-secondary); font-size: var(--font-size-xs); }
.sql-profile > span:first-child { flex: 1 1 12em; }
.sql-profile-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-left: auto; }
.sql-status.connected { color: var(--green); }
.sql-workspace :deep(.btn) { height: 26px; padding: 0 10px; gap: 5px; }
.sql-objects .sql-field, .sql-workspace :deep(.sql-field) {
  min-width: 0;
  height: var(--gr-btn-h-sm, 23px);
  padding: 0 7px;
  font-size: var(--font-size-xs);
}
.sql-objects input::placeholder, .sql-workspace :deep(.sql-field::placeholder) { color: var(--text-muted); }
.sql-objects .panel-title-bar button { margin-left: auto; padding: 4px; }
.sql-objects > input { margin: 6px 8px; flex-shrink: 0; }
.sql-object-list { min-height: 0; }
.sql-object-list details[open] .chevron { transform: rotate(90deg); }
.sql-object-list summary::-webkit-details-marker { display: none; }
.sql-object-list button { width: 100%; text-align: left; }
.sql-object-list .sql-object-name { text-transform: none; }
.sql-load-more, .sql-preview { justify-content: center; margin: 4px 6px; background: var(--bg-surface); }
.sql-query-tabs, .sql-result-pane .panel-title-bar { gap: 6px; overflow-x: auto; scrollbar-width: thin; }
.sql-tab, .sql-library-tabs, .sql-library-item { display: flex; align-items: center; gap: 4px; }
.sql-tab, .sql-library-tabs, .panel-tabs { flex-shrink: 0; }
.sql-query-tabs .panel-tabs { flex-shrink: 1; min-width: 6em; overflow-x: auto; scrollbar-width: thin; }
.sql-tab button { height: 100%; font-weight: inherit; }
.sql-tab button:first-child { max-width: 18ch; }
.sql-tab button:last-child { padding-inline: 3px; color: var(--text-muted); }
.sql-tab button:last-child:hover { color: var(--text-primary); }
.sql-library-tabs, .sql-clear-log { margin-left: auto; }
.sql-library-tabs button { white-space: nowrap; }
.sql-library-tabs .mi { display: none; }
@container (max-width: 540px) {
  .sql-library-tabs .mi { display: block; }
  .sql-library-tabs span { display: none; }
}
.sql-library-tabs button[aria-pressed="true"] { background: var(--bg-active); color: var(--text-primary); }
.sql-library { max-height: 25%; overflow: auto; padding: 3px 6px; border-bottom: 1px solid var(--border-subtle); }
.sql-library-item button:first-child { display: block; flex: 1; text-align: left; }
.sql-name-form input { flex: 1 1 10em; }
.sql-panes {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 3fr) minmax(0, 5fr);
}
.sql-layout-side .sql-panes { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.sql-layout-side .sql-panes, .sql-layout-tabs .sql-panes { grid-template-rows: minmax(0, 1fr); }
.sql-layout-side .sql-editor-pane { border-right: 1px solid var(--border); }
.sql-layout-stack .sql-result-pane { border-top: 1px solid var(--border); }
.sql-editor-pane, .sql-result-pane { overflow: auto; }
.sql-result-pane .sql-object-name, .sql-hint { color: var(--text-secondary); }
.sql-hint { padding: 7px 8px; }
.sql-workspace .panel-tab:disabled, .sql-object-list button:disabled { opacity: 0.45; cursor: not-allowed; }
:is(.sql-workspace, .sql-objects) :is(button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
