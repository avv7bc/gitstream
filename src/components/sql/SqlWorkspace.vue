<script setup lang="ts">
import { computed, defineAsyncComponent, markRaw, nextTick, onMounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useSqlLog } from "@/composables/useSqlLog";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, disconnectSql, executeSql, sqlEngineNames, useSqlSources, type SqlObject, type SqlRows, type SqlSection } from "@/composables/useSqlSources";
import { monitorSqlConnection, resetSqlConnection, makeSqlTab, sqlWorkspace, writeSavedSql, type SavedSql, type SqlTab } from "@/composables/useSqlWorkspace";
import { sqlCsv } from "@/utils/sqlRows";
import type { SqlNode } from "@/utils/sourceTree";
import MailIcon from "@/components/mail/MailIcon.vue";
import { isRelation, label, objectKey, qualified, sections, toolsFor } from "@/utils/sqlStudio";
import { tableData, type Row, type DataAction } from "@/utils/sqlData";
import SqlDataEditor from "./SqlDataEditor.vue";
import SqlCompare from "./SqlCompare.vue";
import SqlRelations from "./SqlRelations.vue";
import SqlExplorer from "./SqlExplorer.vue";
import { closePanel, isTool, locate, showPanel } from "@/utils/sqlDock";
import SqlDock from "./SqlDock.vue";
import SqlQueryPane from "./SqlQueryPane.vue";
import SqlResultTable from "./SqlResultTable.vue";
import SqlLog from "./SqlLog.vue";

const SqlDesigner = defineAsyncComponent(() => import("./SqlDesigner.vue"));
const props = defineProps<{ node: SqlNode }>();
const { i18n } = useI18n();
const { sqlSettings } = useSqlSources();
const log = useSqlLog(props.node.id);
const view = sqlWorkspace(props.node.id, i18n.value.sql.query);
const { failed, restored, retrying, connectionError } = monitorSqlConnection(view, () => props.node);
const activeTab = computed(() => view.tabs.find(tab => tab.id === view.current) ?? view.tabs[0]);
const dock = ref<InstanceType<typeof SqlDock>>();
const queries = computed(() => new Map(view.tabs.map(tab => [tab.id, tab])));
const available = computed(() => view.connected && !view.connectRequest);
const selectedKey = computed(() => view.selected && objectKey(view.selected));
const designer = ref<{ object?: SqlObject; schema: string }>();
const dataEditor = ref<{ action: DataAction; original?: Row }>();
const engine = props.node.profile.engine;
const previewSql = (o: SqlObject) => "SELECT * FROM " + qualified(engine, o) + " LIMIT 100;";
const editableData = computed(() => {
  const tab = activeTab.value, object = tab.preview;
  if (!available.value || props.node.profile.readOnly || object?.kind !== "table" || !view.columns
    || objectKey(object) !== selectedKey.value || tab.sql !== previewSql(object) || !tab.result || tab.pending) return;
  const data = tableData(engine,object,view.columns);
  const fields = tab.result.columns;
  if (fields.length !== data.names.length || !fields.every((field,i) => field.name === data.names[i])) return;
  return data;
});
const schemas = computed(() => [...new Set(view.objects.map(o => o.schema))]);
const tools = toolsFor(engine);
const availableSections = computed(() => view.selected ? sections(engine, view.selected) : []);
const sourceSql = computed(() => {
  if (view.section !== "source" || view.details?.truncated || !view.selected) return "";
  const body = view.details?.rows.map(row => row[0]).join("");
  if (!body) return "";
  if (engine === "postgres" && ["view","materialized"].includes(view.selected.kind)) {
    const prefix = view.selected.kind === "view" ? "CREATE OR REPLACE VIEW" : "CREATE MATERIALIZED VIEW";
    return prefix + " " + qualified(engine, view.selected) + " AS\n" + body;
  }
  return body;
});
const libraries = ["saved", "history"] as const;
const comparing = ref(false);
function reportError(error: unknown) {
  log.notify({ kind: "error", title: i18n.value.sql.error, text: String(error) });
}
const disconnecting = ref(false);
const completion = computed(() => {
  const objects: Record<string, string[]> = Object.create(null);
  for (const item of view.objects) {
    if (!isRelation(item)) continue;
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

watch(editableData, () => { dataEditor.value = undefined; });
watch(() => view.connected, online => { if (!online) designer.value = undefined; });
onMounted(() => {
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
      for (const [schema, name, kind, id, detail] of response.rows) {
        if (schema != null && name != null) objects.push({ schema, name, kind: kind ?? "", id: id ? Number(id) : undefined, detail: detail ?? "" });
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
      if (current) void inspect(current, view.section);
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
  view.columns = view.details = null;
}

function pickObject(object: SqlObject) {
  showPanel(view.dock, "structure");
  if (selectedKey.value === objectKey(object) && (view.columnRequest || view.details)) return;
  void inspect(object, sections(engine, object)[0]);
}

async function inspect(object: SqlObject, section: SqlSection) {
  comparing.value = false;
  if (selectedKey.value !== objectKey(object)) clearSelection();
  if (view.columnRequest) void cancelSql(view.columnRequest).catch(() => undefined);
  const request = crypto.randomUUID();
  view.columnRequest = request;
  view.section = section;
  view.selected = object;
  view.details = null;
  try {
    const info = { schema: object.schema, table: object.name };
    const data = await executeSql(props.node.profile, section === "columns" ? { kind: "columns", ...info }
      : { kind: "details", ...info, objectKind: object.kind, objectId: object.id, section }, request);
    if (view.columnRequest !== request) return;
    if (data.truncated) log.notify({ kind: "warning", title: i18n.value.sql.limited });
    if (section === "source" && (data.truncated || !data.rows.length)) {
      if (!data.truncated) log.notify({ kind: "warning", title: i18n.value.studio.missing });
      return;
    }
    view.details = markRaw(data);
    if (section === "columns") view.columns = view.details;
  } catch (error) {
    if (view.columnRequest === request && !failed(error)) reportError(error);
  } finally {
    if (view.columnRequest === request) view.columnRequest = null;
  }
}

function createObject(schema?: string) {
  if (!available.value || props.node.profile.readOnly) return;
  designer.value = { schema: schema ?? view.selected?.schema ??
    (engine === "sqlite" ? "main" : engine === "postgres" ? "public" : props.node.profile.database ?? "") };
}

function editObject(object: SqlObject) {
  pickObject(object);
  if (isRelation(object) && !view.columns && view.section !== "columns") void inspect(object,"columns");
  designer.value = { object, schema: object.schema };
}

function submitDesign(sql: string, execute: boolean) {
  if (!available.value) return;
  const tab = newTab(designer.value?.object?.name ?? sql.split(" ")[0], sql);
  designer.value = undefined;
  if (execute) void run(sql, tab);
}

function showTool(event: Event) {
  const select = event.target as HTMLSelectElement;
  const tool = tools.find(t => t.name === select.value);
  select.value = "";
  if (!tool) return;
  const tab = newTab(i18n.value.studio[tool.name], tool.sql);
  void run(tab.sql, tab);
}

function newTab(name?: string, sql?: string, group?: string) {
  const tab = makeSqlTab(name ?? i18n.value.sql.query + " " + (view.tabs.length + 1), sql);
  view.tabs.push(tab);
  showPanel(view.dock, tab.id, group ?? locate(view.dock, view.current)?.id);
  view.current = tab.id;
  return activeTab.value;
}

function closeTab(id: string) {
  const tab = queries.value.get(id);
  if (tab?.pending) cancel(tab);
}

function preview(object: SqlObject) {
  if (!available.value) return;
  if (!isRelation(object)) {
    pickObject(object);
    return;
  }
  if (!view.columns && view.section !== "columns") void inspect(object, "columns");
  const tab = newTab(object.name, previewSql(object));
  tab.preview = object;
  void run(tab.sql, tab);
}

function explain(query: string) {
  const tab = newTab(i18n.value.studio.explain, (engine === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN ") + query);
  void run(tab.sql, tab);
}

async function submitData(sql: string, execute: boolean) {
  if (!editableData.value || !dataEditor.value) return;
  const previewTab = activeTab.value;
  const action = dataEditor.value.action;
  dataEditor.value = undefined;
  const tab = newTab(i18n.value.studio[action],sql);
  if (!execute) return;
  await run(sql,tab);
  if (!tab.result) return;
  if (tab.result.affected === 0 && (action === "delete" || action === "update")) {
    log.notify({ kind: "warning", title: i18n.value.studio.changed });
  } else {
    log.notify({ kind: "success", title: i18n.value.sql.complete, text: tab.name });
  }
  if (view.current === tab.id && previewTab.preview && locate(view.dock, previewTab.id) &&
    previewTab.sql === previewSql(previewTab.preview) && !previewTab.pending) {
    view.current = previewTab.id;
    showPanel(view.dock, previewTab.id);
    if (tab.sql === sql) {
      closePanel(view.dock, tab.id);
      view.dock.closed = view.dock.closed.filter(item => item.id !== tab.id);
      view.tabs = view.tabs.filter(item => item.id !== tab.id);
    }
    await run(previewTab.sql,previewTab);
  }
}

async function run(sql: string, tab = activeTab.value) {
  if (tab.preview && sql !== previewSql(tab.preview)) tab.preview = undefined;
  if (!available.value || !sql.trim() || tab.pending) return;
  const request = crypto.randomUUID();
  tab.pending = request;
  view.current = tab.id;
  const output = locate(view.dock, "rows");
  if (output?.active !== "log") showPanel(view.dock, "rows");
  const started = performance.now();
  try {
    const result = await executeSql(props.node.profile, { kind: "query", sql }, request);
    if (tab.pending === request) {
      tab.result = markRaw(result);
      const elapsed = performance.now() - started;
      if (/^\s*(?:create|alter|drop|rename|comment|truncate|refresh|reindex|grant|revoke)\b/i.test(sql)) {
        log.notify({ kind: "success", title: i18n.value.sql.complete, text: tab.name });
        void connect();
      } else log.queryResult(result, elapsed);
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
    }
  }
}

function cancel(tab: SqlTab) {
  if (!tab.pending) return;
  void cancelSql(tab.pending)
    .then(() => log.notify({ title: i18n.value.sql.cancelled }))
    .catch(reportError);
  tab.pending = null;
  tab.result = null;
}

function storeQuery(name: string, tab: SqlTab) {
  const queries = [{ name, sql: tab.sql }, ...view.saved.filter(item => item.name !== name)];
  try {
    writeSavedSql(props.node.id, queries);
    view.saved = queries;
    tab.name = name;
    showPanel(view.dock, "saved");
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

async function exportCsv(rows: SqlRows["rows"], marker: string) {
  const result = activeTab.value.result;
  if (!result?.columns.length) return;
  try {
    const path = await save({ defaultPath: "query.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    const contents = sqlCsv(result.columns.map(column => column.name), rows, marker);
    await invoke("sql_write_csv", { path, contents });
    log.record({ kind: "success", title: i18n.value.sql.exported, summary: i18n.value.sql.rows.replace("{n}", String(rows.length)) });
  } catch (error) {
    reportError(error);
  }
}

async function createQuery(item?: SavedSql, group?: string) {
  const tab = newTab(item?.name, item?.sql, group);
  await nextTick();
  document.querySelector<HTMLElement>("#sql-panel-" + tab.id + " .cm-content")?.focus();
}
</script>

<template>
  <section class="sql-workspace" aria-label="SQL Manager">
    <div class="panel-title-bar sql-title">
      <MailIcon name="database" :size="15" />
      <span class="panel-title">SQL Manager</span>
      <span class="sql-source-name" :title="node.name">{{ node.name }}</span>
      <div class="sql-library-tabs">
        <button v-for="kind in libraries" :key="kind" class="toolbar-btn"
          :aria-label="i18n.sql[kind]" :title="i18n.sql[kind]" @click="showPanel(view.dock, kind)">
          <MailIcon :name="kind === 'saved' ? 'star' : 'history'" /><span>{{ i18n.sql[kind] }}</span>
        </button>
        <button id="sql-tabs-menu" class="toolbar-btn" :aria-label="i18n.sql.tabs" :title="i18n.sql.tabs" @click="dock?.openMenu($event)">
          <MailIcon name="layers" /><span>{{ i18n.sql.tabs }}</span><MailIcon name="down" :size="12" />
        </button>
      </div>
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

    <SqlDataEditor v-if="dataEditor && editableData" :data="editableData" :action="dataEditor.action"
      :original="dataEditor.original" :disabled="!available" @close="dataEditor = undefined" @submit="submitData" />
    <SqlDesigner v-if="designer && view.connected" :profile="node.profile" :schema="designer.schema" :schemas="schemas"
      :object="designer.object" :columns="view.columns" :disabled="!available || !!view.columnRequest"
      @close="designer = undefined" @submit="submitDesign" />

    <SqlDock ref="dock" :view="view" :source="node.id" @create="createQuery(undefined, $event)" @close="closeTab">
      <template #actions="{ id }">
        <template v-if="id === 'objects'">
          <button v-if="!node.profile.readOnly" class="toolbar-btn studio-create" :disabled="!available"
            :title="i18n.studio.create" :aria-label="i18n.studio.create" @click="createObject()"><MailIcon name="plus" /></button>
          <button class="toolbar-btn sql-refresh" :disabled="!!view.connectRequest || retrying"
            :title="i18n.sql.refresh" :aria-label="i18n.sql.refresh" @click="connect()"><MailIcon name="fetch" /></button>
        </template>
        <button v-if="id === 'log' && log.entries.length" class="toolbar-btn sql-clear-log"
          :title="i18n.sql.clearLog" :aria-label="i18n.sql.clearLog" @click="log.clear"><MailIcon name="trash" /></button>
        <span v-if="view.selected && id === 'structure'" class="sql-object-name">{{ view.selected.schema }}.{{ label(view.selected) }}</span>
      </template>
      <template #default="{ id }">
        <SqlExplorer v-if="id === 'objects'" :profile="node.profile" :objects="view.objects" :selected="view.selected"
          :available="available" :loading="!!view.connectRequest || retrying" :more="view.moreObjects"
          @create="createObject" @edit="editObject" @preview="preview" @pick="pickObject" @refresh="connect" />
        <div v-else-if="id === 'saved' || id === 'history'" class="sql-library">
          <div v-for="(item, index) in view[id]" :key="index" class="sql-library-item">
            <button class="toolbar-btn" @click="createQuery(item)">{{ item.name }}</button>
            <button v-if="id === 'saved'" class="toolbar-btn" :aria-label="i18n.repos.delete + ' ' + item.name" @click="deleteSaved(item)"><MailIcon name="trash" /></button>
          </div>
          <p v-if="!view[id].length" class="sql-hint">{{ i18n.sql.noQueries }}</p>
        </div>
        <SqlLog v-else-if="id === 'log'" :entries="log.entries" />
        <div v-else-if="id === 'structure'" class="sql-result-pane">
          <template v-if="view.selected">
            <div class="sql-strip sql-inspector">
              <button v-for="section in availableSections" :key="section" class="toolbar-btn" :aria-pressed="section === view.section"
                :disabled="!available" @click="inspect(view.selected,section)">{{ i18n.studio.section[section] }}</button>
              <button v-if="view.section === 'columns' && view.columns" class="toolbar-btn compare" :aria-pressed="comparing"
                @click="comparing = !comparing">{{ i18n.studio.compare }}</button>
              <button v-if="sourceSql" class="btn btn-secondary" @click="newTab(label(view.selected),sourceSql)">{{ i18n.studio.openSql }}</button>
              <button v-if="!node.profile.readOnly || isRelation(view.selected)" class="toolbar-btn" :disabled="!available"
                @click="editObject(view.selected)"><MailIcon name="pen" :size="13" />{{ i18n.studio.actions }}</button>
            </div>
            <p v-if="view.columnRequest" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
            <SqlCompare v-else-if="comparing && view.columns" :object="view.selected" :columns="view.columns" :objects="view.objects"
              :profile="node.profile" @error="reportError" @close="comparing=false" @open="newTab(i18n.studio.compare,$event)" />
            <SqlRelations v-else-if="view.section === 'relations' && view.details" :result="view.details"
              :engine="engine" :objects="view.objects" @pick="pickObject" @open="newTab('JOIN',$event)" />
            <pre v-else-if="sourceSql" class="sql-source" tabindex="0">{{ sourceSql }}</pre>
            <SqlResultTable v-else-if="view.details" :result="view.details" structure />
          </template>
          <button v-else class="toolbar-btn sql-choose" @click="showPanel(view.dock, 'objects')">
            <MailIcon name="database" />{{ i18n.sql.chooseObject }}
          </button>
        </div>
        <div v-else-if="id === 'rows'" class="sql-result-pane">
          <p v-if="activeTab.pending" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
          <SqlResultTable v-else-if="activeTab.result" :result="activeTab.result" :data="editableData" @export="exportCsv"
            @change="(action, original) => dataEditor = { action, original }" />
          <p v-else class="sql-hint">{{ i18n.sql.noResult }}</p>
        </div>
        <SqlQueryPane v-else-if="!isTool(id)" :tab="queries.get(id)!" :available="available" :schema="completion"
          :engine="node.profile.engine" @run="run" @cancel="cancel" @save="storeQuery" @explain="explain">
          <select class="sql-field" :disabled="!available" :aria-label="i18n.studio.tools" @change="showTool">
            <option value="">{{ i18n.studio.tools }}</option>
            <option v-for="tool in tools" :key="tool.name" :value="tool.name">{{ i18n.studio[tool.name] }}</option>
          </select>
        </SqlQueryPane>
      </template>
    </SqlDock>
  </section>
</template>

<style scoped>
.sql-workspace, .sql-result-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.sql-workspace {
  flex: 1;
  height: 100%;
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  overflow: hidden;
}
.sql-workspace { background: var(--bg-primary); container-type: inline-size; }
.sql-result-pane { flex: 1; overflow: auto; }
.sql-title { gap: 6px; }
.sql-title .mi { color: var(--accent); }
.sql-title .panel-title { flex-shrink: 0; white-space: nowrap; }
.sql-source-name, .sql-object-name, .sql-profile > span:first-child,
.sql-library-item button:first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sql-source-name { color: var(--text-secondary); }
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
.sql-workspace :deep(.sql-field) {
  min-width: 0;
  height: var(--gr-btn-h-sm, 23px);
  padding: 0 7px;
  font-size: var(--font-size-xs);
}
.sql-workspace :deep(.sql-field::placeholder) { color: var(--text-muted); }
.sql-inspector button[aria-pressed="true"] { color: var(--accent); background: var(--bg-active); }
.sql-inspector { flex-wrap: nowrap; overflow-x: auto; flex-shrink: 0; }
.sql-inspector button { white-space: nowrap; flex-shrink: 0; }
.sql-inspector button:last-child { margin-left: auto; }
.sql-source { font-family: var(--font-mono); padding: 10px 12px; line-height: 1.5; overflow: auto; user-select: text; flex: 1; }
.studio-create, .sql-refresh { padding: 3px; }
.studio-create, .sql-dock-strip + .sql-refresh { margin-left: auto; }
.sql-library-tabs, .sql-library-item { display: flex; align-items: center; gap: 4px; }
.sql-choose { align-self: flex-start; margin: 8px; }
.sql-library-tabs, .sql-clear-log { margin-left: auto; }
.sql-library-tabs button { white-space: nowrap; }
.sql-library-tabs { flex-shrink: 0; }
@container (max-width: 540px) {
  .sql-library-tabs span { display: none; }
}
.sql-library { flex: 1; overflow: auto; padding: 3px 6px; }
.sql-library-item button:first-child { display: block; flex: 1; text-align: left; }
.sql-result-pane .sql-object-name, .sql-hint { color: var(--text-secondary); }
.sql-hint { padding: 7px 8px; }
.sql-workspace :is(button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
