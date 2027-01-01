<script setup lang="ts">
import { computed, markRaw, nextTick, onMounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, disconnectSql, executeSql, sqlEngineNames, useSqlSources, type SqlObject, type SqlRows } from "@/composables/useSqlSources";
import { monitorSqlConnection, resetSqlConnection, makeSqlTab, sqlWorkspace, writeSavedSql, type SavedSql, type SqlTab } from "@/composables/useSqlWorkspace";
import { sqlCsv } from "@/utils/sqlRows";
import type { SqlNode } from "@/utils/sourceTree";
import MailIcon from "@/components/mail/MailIcon.vue";
import SqlEditor from "./SqlEditor.vue";
import SqlResultTable from "./SqlResultTable.vue";

const props = defineProps<{ node: SqlNode }>();
const { i18n } = useI18n();
const { sqlSettings } = useSqlSources();
const view = sqlWorkspace(props.node.id, i18n.value.sql.query);
const { failed, restored, retrying } = monitorSqlConnection(view, () => props.node);
const activeTab = computed(() => view.tabs.find(tab => tab.id === view.current) ?? view.tabs[0]);
const editor = ref<InstanceType<typeof SqlEditor>>();
const objectFilter = ref("");
const layoutKey = "gitstream:sql-layout";
type Layout = "stack" | "side" | "tabs";
const storedLayout = localStorage.getItem(layoutKey);
const layout = ref<Layout>(storedLayout === "side" || storedLayout === "tabs" ? storedLayout : "stack");
const editorPage = ref<"editor" | "results">("editor");
const resultPage = ref<"rows" | "structure">("rows");
const library = ref<"saved" | "history" | null>(null);
const queryName = ref("");
const saveNameOpen = ref(false);
const toolbarError = ref("");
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

watch(layout, value => localStorage.setItem(layoutKey, value));
watch(() => props.node.profile, () => {
  if (!view.connected) void connect();
});
watch(() => view.selected, selected => {
  if (!selected) resultPage.value = "rows";
});
onMounted(() => {
  if (!view.connected && !view.connectRequest && !view.statusError) void connect();
});

async function connect(append = false) {
  if (view.connectRequest || disconnecting.value) return;
  const request = crypto.randomUUID();
  view.connectRequest = request;
  view.statusError = "";
  try {
    const objects = append ? view.objects.slice() : [];
    let more = false;
    do {
      const response = await executeSql(props.node.profile, { kind: "objects", offset: objects.length }, request);
      if (view.connectRequest !== request) return;
      const previous = objects.length;
      for (const [schema, name, kind] of response.rows) {
        if (schema != null && name != null) objects.push({ schema, name, kind: kind ?? "" });
      }
      more = response.truncated && objects.length > previous;
    } while (more && objects.length < view.objects.length);
    view.objects = markRaw(objects);
    view.moreObjects = more;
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
  } catch (error) {
    view.statusError = String(error);
  } finally {
    disconnecting.value = false;
  }
}

function clearSelection() {
  if (view.columnRequest) void cancelSql(view.columnRequest).catch(() => undefined);
  view.columnRequest = null;
  view.selected = null;
  view.columns = null;
  view.structureError = "";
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
    if (view.columnRequest === request) view.columns = markRaw(columns);
  } catch (error) {
    if (view.columnRequest === request) {
      failed(error);
      view.structureError = String(error);
    }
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
  tab.error = "";
  if (tab.id === view.current) resultPage.value = "rows";
  try {
    const result = await executeSql(props.node.profile, { kind: "query", sql }, request);
    if (tab.pending === request) tab.result = markRaw(result);
  } catch (error) {
    if (tab.pending === request) {
      tab.error = failed(error) ? i18n.value.sql.interrupted : String(error);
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
  void cancelSql(tab.pending).catch(error => { toolbarError.value = String(error); });
  tab.pending = null;
  tab.error = i18n.value.sql.cancelled;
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
  } catch (error) {
    toolbarError.value = String(error);
  }
}

function deleteSaved(item: SavedSql) {
  const queries = view.saved.filter(entry => entry !== item);
  try {
    writeSavedSql(props.node.id, queries);
    view.saved = queries;
  } catch (error) {
    toolbarError.value = String(error);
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
  } catch (error) {
    toolbarError.value = String(error);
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
      <span class="sql-source-name">{{ node.name }}</span>
      <select v-model="layout" :aria-label="i18n.sql.layout">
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
      <button v-if="view.connected || view.connectRequest || retrying" class="btn btn-secondary" @click="disconnect">{{ i18n.sql.disconnect }}</button>
      <button v-else class="btn btn-secondary" :disabled="disconnecting" @click="connect()">{{ i18n.sql.connect }}</button>
      <button class="btn btn-secondary" @click="sqlSettings = { node }"><MailIcon name="settings" />{{ i18n.sql.settings }}</button>
    </div>
    <p v-if="view.statusError || toolbarError" class="sql-error" role="alert">{{ view.statusError || toolbarError }}</p>

    <div class="sql-body" :class="'sql-layout-' + layout">
      <aside class="sql-objects">
        <div class="sql-strip">
          <strong>{{ i18n.sql.objects }}</strong>
          <button :disabled="!!view.connectRequest || retrying" :title="i18n.sql.refresh" :aria-label="i18n.sql.refresh" @click="connect()"><MailIcon name="fetch" /></button>
        </div>
        <input v-model="objectFilter" :placeholder="i18n.sql.searchObjects" :aria-label="i18n.sql.searchObjects" />
        <div class="sql-object-list" v-memo="[objectGroups, selectedKey, available, view.connectRequest, i18n.sql.noObjects]">
          <details v-for="[schema, objects] in objectGroups" :key="schema" open>
            <summary><MailIcon name="custom" />{{ schema }}</summary>
            <button v-for="object in objects" :key="objectKey(object)" :aria-pressed="selectedKey === objectKey(object)"
              :title="object.kind" :disabled="!available" @click="pickObject(object)" @dblclick="preview">
              <MailIcon name="list" />{{ object.name }}
            </button>
          </details>
          <p v-if="!objectGroups.size && !view.connectRequest" class="sql-hint">{{ i18n.sql.noObjects }}</p>
        </div>
        <button v-if="view.moreObjects" class="btn btn-secondary sql-load-more" :disabled="!available" @click="connect(true)">{{ i18n.sql.loadMore }}</button>
        <button v-if="view.selected" class="btn btn-secondary sql-preview" :disabled="!available" @click="preview">{{ i18n.sql.preview }}</button>
      </aside>

      <div class="sql-work-area">
        <div class="sql-strip sql-query-tabs" :aria-label="i18n.sql.editor">
          <div v-for="tab in view.tabs" :key="tab.id" class="sql-tab" :class="{ current: tab.id === activeTab.id }">
            <button :aria-pressed="tab.id === activeTab.id" @click="view.current = tab.id; editorPage = 'editor'; resultPage = 'rows'; saveNameOpen = false">{{ tab.name }}</button>
            <button :aria-label="i18n.toast.close + ' ' + tab.name" @click="closeTab(tab)">×</button>
          </div>
          <button :aria-label="i18n.sql.newQuery" :title="i18n.sql.newQuery" @click="createQuery()"><MailIcon name="plus" /></button>
          <div class="sql-library-tabs">
            <button :aria-pressed="library === 'saved'" @click="library = library === 'saved' ? null : 'saved'">{{ i18n.sql.saved }}</button>
            <button :aria-pressed="library === 'history'" @click="library = library === 'history' ? null : 'history'">{{ i18n.sql.history }}</button>
          </div>
        </div>
        <div v-if="library" class="sql-library">
          <div v-for="(item, index) in library === 'saved' ? view.saved : view.history" :key="index" class="sql-library-item">
            <button @click="createQuery(item)">{{ item.name }}</button>
            <button v-if="library === 'saved'" :aria-label="i18n.repos.delete + ' ' + item.name" @click="deleteSaved(item)"><MailIcon name="trash" /></button>
          </div>
          <p v-if="!(library === 'saved' ? view.saved : view.history).length" class="sql-hint">{{ i18n.sql.noQueries }}</p>
        </div>
        <div v-if="layout === 'tabs'" class="sql-strip">
          <button :aria-pressed="editorPage === 'editor'" @click="editorPage = 'editor'">{{ i18n.sql.editor }}</button>
          <button :aria-pressed="editorPage === 'results'" @click="editorPage = 'results'">{{ i18n.sql.results }}</button>
        </div>

        <div class="sql-panes">
          <div v-show="layout !== 'tabs' || editorPage === 'editor'" class="sql-editor-pane">
            <div class="sql-strip">
              <button v-if="activeTab.pending" class="btn btn-secondary" @click="cancel">{{ i18n.sql.cancel }}</button>
              <button v-else class="btn btn-primary" :disabled="!available || !activeTab.sql.trim()" title="Ctrl / ⌘ + Enter" @click="editor?.run()">▶ {{ i18n.sql.run }}</button>
              <button :disabled="!activeTab.sql.trim()" @click="beginSave">{{ i18n.sql.saveQuery }}</button>
            </div>
            <form v-if="saveNameOpen" class="sql-strip sql-name-form" @submit.prevent="storeQuery">
              <input v-model="queryName" :placeholder="i18n.sql.queryName" :aria-label="i18n.sql.queryName" required />
              <button type="submit" class="btn btn-primary">{{ i18n.mail.save }}</button>
              <button type="button" class="btn btn-secondary" @click="saveNameOpen = false">{{ i18n.dialog.confirm.cancel }}</button>
            </form>
            <SqlEditor :key="activeTab.id" ref="editor" v-model="activeTab.sql" :engine="node.profile.engine" :title="i18n.sql.editor"
              :schema="completion" @run="run" />
          </div>
          <div v-show="layout !== 'tabs' || editorPage === 'results'" class="sql-result-pane">
            <div class="sql-strip">
              <button :aria-pressed="resultPage === 'rows'" @click="resultPage = 'rows'">{{ i18n.sql.results }}</button>
              <button :aria-pressed="resultPage === 'structure'" :disabled="!view.selected" @click="resultPage = 'structure'">{{ i18n.sql.structure }}</button>
              <span v-if="view.selected && resultPage === 'structure'" class="sql-object-name">{{ view.selected.schema }}.{{ view.selected.name }}</span>
            </div>
            <template v-if="resultPage === 'structure'">
              <p v-if="view.columnRequest" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
              <p v-else-if="view.structureError" class="sql-error" role="alert">{{ view.structureError }}</p>
              <SqlResultTable v-else-if="view.columns" :result="view.columns" structure />
            </template>
            <template v-else>
              <p v-if="activeTab.pending" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
              <p v-else-if="activeTab.error" class="sql-error" role="status">{{ activeTab.error }}</p>
              <SqlResultTable v-else-if="activeTab.result" :result="activeTab.result" @export="exportCsv" />
              <p v-else class="sql-hint">{{ i18n.sql.noResult }}</p>
            </template>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sql-workspace, .sql-work-area, .sql-editor-pane, .sql-result-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.sql-workspace { width: 100%; height: 100%; flex: 1; background: var(--bg-primary); color: var(--text-primary); }
.sql-title { display: flex; align-items: center; gap: 7px; }
.sql-title .mi { color: var(--accent); }
.sql-source-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
.sql-title select { margin-left: auto; }
.sql-profile { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 5px 8px; border-bottom: 1px solid var(--border); }
.sql-profile > span:first-child { flex: 1 1 170px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); font-size: var(--font-size-sm); }
.sql-profile button { display: inline-flex; align-items: center; gap: 5px; }
.sql-read-only, .sql-status { font-size: var(--font-size-sm); color: var(--text-secondary); }
.sql-status.connected { color: var(--green); }
.sql-body { display: grid; grid-template-columns: minmax(139px, 20%) minmax(0, 1fr); min-height: 0; flex: 1; }
.sql-objects { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--border); background: var(--bg-surface); }
.sql-objects > input { margin: 6px; }
.sql-objects strong { flex: 1; font-size: var(--font-size-sm); }
.sql-object-list { min-height: 0; flex: 1; overflow: auto; }
.sql-object-list summary { display: flex; gap: 5px; align-items: center; cursor: pointer; padding: 3px 6px; overflow-wrap: anywhere; }
.sql-object-list details:not([open]) summary { color: var(--text-secondary); }
.sql-object-list button { width: 100%; display: flex; align-items: center; text-align: left; gap: 5px; padding: 4px 6px 4px 19px; overflow-wrap: anywhere; }
.sql-object-list .mi { flex-shrink: 0; color: var(--text-secondary); }
.sql-preview, .sql-load-more { align-self: flex-start; margin: 6px; }
.sql-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 4px 6px; min-height: 30px; border-bottom: 1px solid var(--border); background: var(--bg-surface); }
.sql-strip button:not(.btn), .sql-object-list button, .sql-library button { border: 0; border-radius: 3px; background: transparent; padding: 4px 6px; color: inherit; }
.sql-object-list button { padding-left: 19px; }
.sql-strip button:not(:disabled):hover, .sql-object-list button:hover, .sql-library button:hover { background: var(--bg-hover); }
.sql-strip button[aria-pressed="true"], .sql-object-list button[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 18%, var(--bg-surface)); color: var(--text-primary); }
.sql-query-tabs { max-height: 100px; overflow: auto; }
.sql-tab, .sql-library-tabs, .sql-library-item { display: flex; align-items: center; gap: 2px; min-width: 0; }
.sql-tab.current { border-radius: 3px; background: var(--bg-hover); }
.sql-tab button:first-child { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 170px; }
.sql-library-tabs { margin-left: auto; }
.sql-library { max-height: 120px; overflow: auto; padding: 3px 6px; border-bottom: 1px solid var(--border); }
.sql-library-item button:first-child { flex: 1; text-align: left; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.sql-panes { display: grid; flex: 1; min-height: 0; grid-template-rows: minmax(160px, .75fr) minmax(145px, 1.25fr); }
.sql-layout-side .sql-panes { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: minmax(0, 1fr); }
.sql-layout-side .sql-editor-pane { border-right: 1px solid var(--border); }
.sql-layout-tabs .sql-panes { grid-template-rows: minmax(0, 1fr); }
.sql-layout-stack .sql-result-pane { border-top: 1px solid var(--border); }
.sql-title select, .sql-workspace input {
  min-width: 0; max-width: 100%; border: 1px solid var(--border); border-radius: 4px;
  background: var(--bg-primary); color: var(--text-primary); padding: 4px 6px;
}
.sql-object-name, .sql-hint, .sql-error { font-size: var(--font-size-sm); color: var(--text-secondary); margin: 0; }
.sql-hint, .sql-error { padding: 7px 8px; }
.sql-error { color: var(--red); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 120px; overflow: auto; user-select: text; }
</style>
