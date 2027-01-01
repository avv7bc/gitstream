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
import SqlEditor from "./SqlEditor.vue";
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
const editor = ref<InstanceType<typeof SqlEditor>>();
const queryTabs = ref<HTMLElement>();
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
const layoutKey = "gitstream:sql-layout";
type Layout = "stack" | "side" | "tabs";
const storedLayout = localStorage.getItem(layoutKey);
const layout = ref<Layout>(storedLayout === "side" || storedLayout === "tabs" ? storedLayout : "stack");
const editorPage = ref<"editor" | "results">("editor");
const resultPage = ref<"rows" | "structure" | "log">("rows");
const libraries = ["saved", "history"] as const;
const library = ref<typeof libraries[number] | null>(null);
const comparing = ref(false);
const queryName = ref("");
const saveNameOpen = ref(false);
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

function revealQuery() {
  queryTabs.value?.querySelector(".sql-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

watch([() => activeTab.value.id, () => activeTab.value.name], revealQuery, { flush: "post" });
watch(editableData, () => { dataEditor.value = undefined; });
watch(() => view.connected, online => { if (!online) designer.value = undefined; });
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
  resultPage.value = "structure";
  if (layout.value === "tabs") editorPage.value = "results";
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

function explain() {
  const query = editor.value?.selectedQuery().trim() || activeTab.value.sql;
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
  if (view.current === tab.id && previewTab.preview && view.tabs.includes(previewTab) &&
    previewTab.sql === previewSql(previewTab.preview) && !previewTab.pending) {
    view.current = previewTab.id;
    if (tab.sql === sql) closeTab(tab);
    await run(previewTab.sql,previewTab);
  }
}

async function run(sql: string, tab = activeTab.value) {
  if (tab.preview && sql !== previewSql(tab.preview)) tab.preview = undefined;
  if (!available.value || !sql.trim() || tab.pending) return;
  const request = crypto.randomUUID();
  tab.pending = request;
  if (tab.id === view.current && resultPage.value !== "log") resultPage.value = "rows";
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
      <SqlExplorer :profile="node.profile" :objects="view.objects" :selected="view.selected" :available="available"
        :loading="!!view.connectRequest || retrying" :more="view.moreObjects"
        @create="createObject" @edit="editObject" @preview="preview" @pick="pickObject" @refresh="connect" />
    </Teleport>

    <SqlDataEditor v-if="dataEditor && editableData" :data="editableData" :action="dataEditor.action"
      :original="dataEditor.original" :disabled="!available" @close="dataEditor = undefined" @submit="submitData" />
    <SqlDesigner v-if="designer && view.connected" :profile="node.profile" :schema="designer.schema" :schemas="schemas"
      :object="designer.object" :columns="view.columns" :disabled="!available || !!view.columnRequest"
      @close="designer = undefined" @submit="submitDesign" />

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
            <button class="toolbar-btn" :disabled="!available || !activeTab.sql.trim()" @click="explain">{{ i18n.studio.explain }}</button>
            <select class="sql-field" :disabled="!available" :aria-label="i18n.studio.tools" @change="showTool">
              <option value="">{{ i18n.studio.tools }}</option>
              <option v-for="tool in tools" :key="tool.name" :value="tool.name">{{ i18n.studio[tool.name] }}</option>
            </select>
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
            <span v-if="view.selected && resultPage === 'structure'" class="sql-object-name">{{ view.selected.schema }}.{{ label(view.selected) }}</span>
          </div>
          <SqlLog v-if="resultPage === 'log'" :entries="log.entries" />
          <template v-else-if="resultPage === 'structure' && view.selected">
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
          <template v-else>
            <p v-if="activeTab.pending" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
            <SqlResultTable v-else-if="activeTab.result" :result="activeTab.result" :data="editableData" @export="exportCsv"
              @change="(action, original) => dataEditor = { action, original }" />
            <p v-else class="sql-hint">{{ i18n.sql.noResult }}</p>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sql-workspace, .sql-work-area, .sql-editor-pane, .sql-result-pane {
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
.sql-work-area { flex: 1; }
.sql-title { gap: 6px; }
.sql-title .mi { color: var(--accent); }
.sql-title .panel-title { flex-shrink: 0; white-space: nowrap; }
.sql-title select { margin-left: auto; max-width: 50%; }
.sql-source-name, .sql-object-name, .sql-profile > span:first-child,
.sql-tab button:first-child, .sql-library-item button:first-child {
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
.sql-workspace .panel-tab:disabled { opacity: 0.45; cursor: not-allowed; }
.sql-workspace :is(button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
