<script setup lang="ts">
import { computed, defineAsyncComponent, markRaw, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { queryRelations,errorOffset } from "@/utils/sqlEditorTools";
import { requireFull,relationName } from "@/utils/sqlTools";
import { joins } from "@/utils/sqlRelations";
import { linkRows } from "@/utils/sqlGraph";
import SqlToolDialog from "./SqlToolDialog.vue";
import { splitScript, transactionState } from "@/utils/sqlScript";
import { firstPage, pageSql, type Page } from "@/utils/sqlPage";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useSqlLog } from "@/composables/useSqlLog";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, disconnectSql, executeSql, sqlEngineNames, useSqlSources, type SqlObject, type SqlRows, type SqlSection } from "@/composables/useSqlSources";
import { isSqlTabInspecting, monitorSqlConnection, resetSqlConnection, makeSqlTab, sqlWorkspace, type SqlHistoryEntry, type SqlTab } from "@/composables/useSqlWorkspace";
import { sqlCsv } from "@/utils/sqlRows";
import type { SqlNode, SqlProfile } from "@/utils/sourceTree";
import MailIcon from "@/components/mail/MailIcon.vue";
import LoadingSpinner from "@/components/LoadingSpinner.vue";
import { design, draft, isRelation, label, objectKey, qualified, sections, toolsFor, type TableMenuAction } from "@/utils/sqlStudio";
import { tableData, type Row, type DataAction } from "@/utils/sqlData";
import SqlChange from "./SqlChange.vue";
import SqlTableEditor from "./SqlTableEditor.vue";
import SqlDataEditor from "./SqlDataEditor.vue";
import SqlCompare from "./SqlCompare.vue";
import SqlRelations from "./SqlRelations.vue";
import { fetchSqlCatalog } from "@/composables/sqlCatalog";
import SqlOutput from "./SqlOutput.vue";
import { closePanel, groups, isTool, locate, showPanel } from "@/utils/sqlDock";
import SqlDock from "./SqlDock.vue";
import SqlQueryPane from "./SqlQueryPane.vue";
import SqlResultTable from "./SqlResultTable.vue";
import SqlLog from "./SqlLog.vue";

const SqlDesigner = defineAsyncComponent(() => import("./SqlDesigner.vue"));
const toolPanels = {
  access:defineAsyncComponent(()=>import("./SqlAccess.vue")),
  monitor:defineAsyncComponent(()=>import("./SqlMonitor.vue")),
  backup:defineAsyncComponent(()=>import("./SqlBackup.vue")),
  sqlite:defineAsyncComponent(()=>import("./SqliteMaintenance.vue")),
  clickhouse:defineAsyncComponent(()=>import("./SqlClickHouseTools.vue")),
  routines:defineAsyncComponent(()=>import("./SqlRoutineEditor.vue")),
  diagram:defineAsyncComponent(()=>import("./SqlGraph.vue")),
  profile:defineAsyncComponent(()=>import("./SqlProfiler.vue")),
  sync:defineAsyncComponent(()=>import("./SqlSync.vue")),
  transfer:defineAsyncComponent(()=>import("./SqlTransfer.vue")),
};
type Tool = "access"|"monitor"|"backup"|"maintain"|"migrate"|"parts"|"mutations"|"routines"|"diagram"|"profile"|"sync"|"transfer";
const props = defineProps<{ node: SqlNode; sources: SqlNode[] }>();
const emit = defineEmits<{ selectSource: [node: SqlNode] }>();
const { i18n } = useI18n();
const { sqlSettings, sqlNavigation, sqlTreeExpanded, sqlTreeFilter } = useSqlSources();
const log = useSqlLog(props.node.id);
const view = sqlWorkspace(props.node.id, i18n.value.sql.query);
const { failed, restored, retrying, connectionError } = monitorSqlConnection(view, () => props.node);
const activeTab = computed(() => view.tabs.find(tab => tab.id === view.current) ?? view.tabs[0]);
const tableInspecting = computed(() => isSqlTabInspecting(activeTab.value, view));
const dock = ref<InstanceType<typeof SqlDock>>();
const queries = computed(() => new Map(view.tabs.map(tab => [tab.id, tab])));
const available = computed(() => view.connected && !view.connectRequest);
const selectedKey = computed(() => view.selected && objectKey(view.selected));
const focusTable = computed(() => {
  const tab = activeTab.value;
  return !!(tab.tableSection && tab.preview && (!view.selected || selectedKey.value === objectKey(tab.preview)));
});
const showValue = ref(true);
const editTable = ref(false);
const dropping = ref<SqlObject>();
function submitTable(sql:string,execute:boolean) {
  editTable.value=false;
  const tab = newTab(i18n.value.studio.editTable,sql);
  if (execute) void run(sql,tab,"plan");
}
const designer = ref<{ object?: SqlObject; schema: string }>();
const dataEditor = ref<{ action: DataAction; original?: Row }>();
const engine = props.node.profile.engine;
const dropSql = computed(() => {
  const table = dropping.value;
  return table ? design(engine, "drop", draft(engine, table.schema), table) : "";
});
const tool = ref<{kind:Tool; object?:SqlObject; query?:string}>();
const related = ref<{name:string;sql:string}[]>();
const relationRequest = ref<{ id: string; tabId: string }>();
const advanced = computed<Tool[]>(()=>{
  const items:Tool[]=["backup","sync","transfer"];
  if (engine==="postgres") items.push("access");
  if (engine==="sqlite") items.push("maintain");
  else items.push("monitor");
  if (engine!=="clickhouse") items.push("diagram");
  return items;
});
function manage(kind: Tool) {
  tool.value = { kind, object: activeTab.value.preview ?? view.selected ?? undefined,
    query: activeTab.value.executed ?? activeTab.value.sql };
}
function openToolSql(sql:string) {
  newTab(tool.value?i18n.value.second[tool.value.kind]:i18n.value.second.related,sql);
  tool.value=undefined;
  related.value=undefined;
}
function sqlitePragma(sql:string) {
  if (activeTab.value.transaction || activeTab.value.manual) {
    log.notify({kind:"warning",title:i18n.value.studio.transactionOpen});
    return;
  }
  void run(sql,activeTab.value,"editor");
}
function openRestored(profile:SqlProfile) {
  sqlSettings.value={node:{id:profile.id,type:"sql",name:profile.database ?? profile.path?.split(/[\\/]/).pop() ?? i18n.value.second.restore,profile}};
  tool.value=undefined;
}
async function relatedRows(row:Row) {
  const tab=activeTab.value;
  const table=tab.preview;
  if (!table || !tab.result || engine==="clickhouse") return;
  if (relationRequest.value) void cancelSql(relationRequest.value.id).catch(() => undefined);
  const request = crypto.randomUUID();
  relationRequest.value = { id: request, tabId: tab.id };
  try {
    const result=requireFull(await executeSql(props.node.profile,{kind:"details",schema:table.schema,table:table.name,objectKind:table.kind,objectId:table.id,section:"relations"},request));
    if (relationRequest.value?.id !== request || !tab.result) return;
    const queries=joins(engine,result.rows).flatMap(link=>{
      const sql=linkRows(engine,link,table,row,tab.result!.columns);
      if (!sql) return [];
      const target=relationName(link.child)===relationName(table)?link.parent:link.child;
      return [{name:relationName(target),sql}];
    });
    if (queries.length) related.value=queries;
    else log.notify({kind:"info",title:i18n.value.studio.missing});
  } catch (error) {
    if (relationRequest.value?.id === request) reportError(error);
  } finally {
    if (relationRequest.value?.id === request) relationRequest.value = undefined;
  }
}
onUnmounted(() => {
  if (relationRequest.value) void cancelSql(relationRequest.value.id).catch(() => undefined);
  relationRequest.value = undefined;
});
const previewSql = (o: SqlObject,page?: Page) => pageSql(engine,o,page);
const editableData = computed(() => {
  const tab = activeTab.value, object = tab.preview;
  if (tab.transaction || tab.manual) return;
  if (!available.value || props.node.profile.readOnly || object?.kind !== "table" || !view.columns
    || objectKey(object) !== selectedKey.value || tab.sql !== previewSql(object,tab.page) || !tab.result || tab.pending) return;
  const data = tableData(engine,object,view.columns);
  const fields = tab.result.columns;
  if (fields.length !== data.names.length || !fields.every((field,i) => field.name === data.names[i])) return;
  return data;
});
const schemas = computed(() => [...new Set(view.objects.map(o => o.schema))]);
function revealNavigator() {
  sqlTreeExpanded.value.add(props.node.id);
  emit("selectSource", props.node);
}

async function selectSchema(schema: string, tab: SqlTab) {
  if (tab.transaction || tab.pending) {
    log.notify({ kind: "warning", title: i18n.value.sqlConsole.schemaTransaction });
    return;
  }
  const namespace = schema || undefined;
  const closeSession = tab.namespace !== namespace && tab.session;
  tab.namespace = namespace;
  if (closeSession) await endSession(tab);
  view.navigatorSchema = tab.namespace;
  sqlTreeFilter.value = "";
  revealNavigator();
}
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
const connectionStatus = computed(() => {
  const t = i18n.value.sql;
  if (retrying.value) return t.reconnecting.replace("{n}", String(view.reconnectAttempt));
  if (view.connectRequest) return t.testing;
  return view.connected ? t.connected : t.offline;
});
const comparing = ref(false);
function reportError(error: unknown) {
  log.notify({ kind: "error", title: i18n.value.sql.error, text: String(error) });
}
const disconnecting = ref(false);
const completionCache=ref<Record<string,string[]>>({});
watch(()=>[activeTab.value.sql,view.objects,available.value] as const,([sql,objects,ready],_,cleanup)=>{
  if (!ready) return;
  const requested=queryRelations(sql,engine).map(r=>r.name);
  const pending=objects.filter(o=>isRelation(o) && requested.some(name=>[o.name,relationName(o)].some(n=>n.toLowerCase()===name.toLowerCase())) && !completionCache.value[objectKey(o)]).slice(0,20);
  if (!pending.length) return;
  let alive=true,request="";
  const timer=window.setTimeout(async ()=>{
    for(const object of pending) {
      if(!alive) break;
      try {
        request=crypto.randomUUID();
        const result=await executeSql(props.node.profile,{kind:"columns",schema:object.schema,table:object.name},request,{background:true});
        if(alive) completionCache.value[objectKey(object)]=result.rows.flatMap(row=>row[0] ?? []);
      } catch { if(alive) break; }
    }
  },300);
  cleanup(()=>{alive=false;clearTimeout(timer);if(request) void cancelSql(request);});
},{immediate:true});
const completion = computed(() => {
  const objects: Record<string, string[]> = Object.create(null);
  for (const item of view.objects) {
    if (!isRelation(item)) continue;
    const fields = objectKey(item) === selectedKey.value && view.columns ? view.columns.rows.flatMap(row => row[0] ?? [])
      : completionCache.value[objectKey(item)] ?? [];
    objects[item.schema + "." + item.name] = fields;
    if (!(item.name in objects) || fields.length) objects[item.name] = fields;
  }
  return objects;
});
const location = computed(() => {
  const profile = props.node.profile;
  const target = profile.engine === "sqlite" ? profile.path : profile.host + ":" + profile.port + "/" + profile.database;
  const address = profile.ssh ? target + " · SSH " + profile.ssh.host : target;
  return sqlEngineNames[profile.engine] + " · " + address;
});

watch(editableData, () => { dataEditor.value = undefined; });
watch(() => view.connected, online => {
  if (!online) {
    designer.value = undefined;
    dropping.value = undefined;
    editTable.value = false;
  }
});
onMounted(() => {
  if (!view.connected && !view.connectRequest && !view.statusError) void connect();
});

const jumpRequest = ref<string>();
async function jumpToObject(raw: string) {
  const term = raw.trim().replaceAll('"', "").replaceAll("`", "");
  if (!available.value || !term) {
    revealNavigator();
    return;
  }
  if (jumpRequest.value) void cancelSql(jumpRequest.value).catch(() => undefined);
  const request = jumpRequest.value = crypto.randomUUID();
  try {
    const { items } = await fetchSqlCatalog(props.node.profile, { kind: "search", term, offset: 0 }, request);
    if (jumpRequest.value !== request) return;
    revealNavigator();
    sqlTreeFilter.value = term;
    const match = term.toLocaleLowerCase();
    const exact = items.filter(object => [object.name, object.schema + "." + object.name].some(name => name.toLocaleLowerCase() === match));
    if (exact.length === 1) {
      if (isRelation(exact[0])) void openTable(exact[0], "structure");
      else pickObject(exact[0]);
    } else if (!items.length) log.notify({ kind: "info", title: i18n.value.studio.missing });
  } catch (error) {
    if (jumpRequest.value === request) reportError(error);
  } finally {
    if (jumpRequest.value === request) jumpRequest.value = undefined;
  }
}
onUnmounted(() => {
  if (jumpRequest.value) void cancelSql(jumpRequest.value).catch(() => undefined);
  jumpRequest.value = undefined;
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
      const page = await fetchSqlCatalog(props.node.profile, {
        kind: "objects", offset: objects.length,
        createIfMissing: !refreshing && props.node.profile.createIfMissing,
      }, request);
      if (view.connectRequest !== request) return;
      objects.push(...page.items);
      more = page.more;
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
  if (disconnecting.value || view.tabs.some(tab => !canClose(tab.id))) return;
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

let columnLoad: Promise<SqlRows | undefined> | undefined;
onUnmounted(() => { columnLoad = undefined; });

function clearSelection() {
  columnLoad = undefined;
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

function inspect(object: SqlObject, section: SqlSection) {
  const request = loadSection(object, section);
  columnLoad = section === "columns" ? request : undefined;
  return request;
}

async function loadSection(object: SqlObject, section: SqlSection) {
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
    return data;
  } catch (error) {
    if (view.columnRequest === request && !failed(error)) reportError(error);
  } finally {
    if (view.columnRequest === request) view.columnRequest = null;
  }
}

async function tableAction(action: TableMenuAction, table: SqlObject) {
  if (!available.value || table.kind !== "table") return;
  if (action === "open") return openTable(table, "data");
  if (props.node.profile.readOnly) return;
  if (action === "drop") {
    dropping.value = table;
    return;
  }
  const columns = await inspect(table, "columns");
  if (!columns || columns.truncated || view.columns !== columns || !available.value) return;
  if (!dropping.value && !designer.value) editTable.value = true;
}

async function confirmDrop() {
  const table = dropping.value;
  if (!table || !available.value || props.node.profile.readOnly) return;
  const tab = newTab(table.name, dropSql.value);
  dropping.value = undefined;
  if (await run(tab.sql, tab)) {
    const key = objectKey(table);
    view.objects = view.objects.filter(item => objectKey(item) !== key);
    for (const preview of view.tabs.filter(item => item.preview && objectKey(item.preview) === key)) {
      closePanel(view.dock, preview.id);
      view.dock.closed = view.dock.closed.filter(item => item.id !== preview.id);
      view.tabs = view.tabs.filter(item => item.id !== preview.id);
    }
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

function showTool(item: typeof tools[number]) {
  const tab = newTab(i18n.value.studio[item.name], item.sql);
  void run(tab.sql, tab);
}

function newTab(name?: string, sql?: string, group?: string) {
  const tab = makeSqlTab(name ?? i18n.value.sql.query + " " + (view.tabs.length + 1), sql);
  tab.namespace = activeTab.value?.namespace;
  view.tabs.push(tab);
  showPanel(view.dock, tab.id, group ?? locate(view.dock, view.current)?.id);
  view.current = tab.id;
  return activeTab.value;
}

function closeTab(id: string) {
  const tab = queries.value.get(id);
  if (tab?.pending) cancel(tab);
  if (tab) void endSession(tab);
}

type TableSection = NonNullable<SqlTab["tableSection"]>;
const tableSections = ["data", "structure", "ddl"] as const;
const tableLabels = computed(() => ({
  data: i18n.value.sqlConsole.data, structure: i18n.value.sqlConsole.tableStructure, ddl: i18n.value.sqlConsole.ddl,
}));

function openTable(object: SqlObject, section: TableSection) {
  if (!available.value) return;
  if (!isRelation(object)) return pickObject(object);
  const key = objectKey(object);
  let tab = view.tabs.find(item => item.preview && objectKey(item.preview) === key && locate(view.dock, item.id));
  if (!tab) {
    const preferred = groups(view.dock.main).find(group => group.tabs.some(id => !isTool(id)));
    tab = newTab(object.name, previewSql(object, firstPage()), preferred?.id);
    tab.preview = object;
    tab.page = firstPage();
    tab.namespace = undefined;
  } else {
    showPanel(view.dock, tab.id);
    view.current = tab.id;
  }
  void selectTableSection(tab, section);
}

async function selectTableSection(tab: SqlTab, section: TableSection) {
  const object = tab.preview;
  if (!object || !available.value) return;
  tab.tableSection = section;
  const key = objectKey(object);
  if (section === "ddl") {
    if (sections(engine, object).includes("source")) await inspect(object, "source");
    return;
  }
  if (selectedKey.value !== key || !view.columns) {
    // The second click may arrive while the first is still loading column metadata.
    const request = (selectedKey.value === key && view.columnRequest && columnLoad) || inspect(object, "columns");
    await request;
    if (selectedKey.value !== key || view.current !== tab.id || !available.value || tab.tableSection !== section) return;
  }
  if (section === "data" && !tab.result && !tab.pending) {
    const keys = view.columns ? tableData(engine, object, view.columns).keys : [];
    tab.page = { ...(tab.page ?? firstPage()), keys };
    tab.sql = previewSql(object, tab.page);
    await run(tab.sql, tab);
  }
}

async function copySql(sql: string) {
  try {
    await navigator.clipboard.writeText(sql);
    log.notify({ kind: "success", title: i18n.value.sql.valueCopied });
  } catch (error) {
    log.notify({ kind: "error", title: i18n.value.sql.copyFailed, text: String(error) });
  }
}

function openPreviewSql(tab: SqlTab) {
  const editorTab = newTab(tab.preview?.name ? tab.preview.name + ".sql" : undefined, tab.sql);
  editorTab.namespace = undefined;
  nextTick(() => document.getElementById("sql-panel-" + editorTab.id)?.querySelector<HTMLElement>(".cm-content")?.focus());
}

function restoreTableSelection(id: string) {
  const tab = queries.value.get(id);
  if (tab?.tableSection && tab.preview && selectedKey.value !== objectKey(tab.preview)) void selectTableSection(tab, tab.tableSection);
}
watch(() => view.current, restoreTableSelection);



function explain(query: string) {
  const tab = newTab(i18n.value.studio.explain, (engine === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN ") + query);
  void run(tab.sql, tab);
}

function startGrid() {
  const tab = activeTab.value, data = editableData.value;
  if (!data || !tab.result || tab.transaction) return;
  tab.draft = {data, rows:tab.result.rows.map(original => ({original,values:original.slice(),remove:false}))};
}

async function applyGrid(sql: string,execute:boolean) {
  const preview = activeTab.value;
  const tab = newTab(i18n.value.studio.changes,sql);
  if (!execute) return;
  const success = await run(sql,tab,"batch");
  if (success) preview.draft = undefined;
  if (view.current !== tab.id || !locate(view.dock,preview.id)) return;
  showPanel(view.dock,preview.id);
  view.current = preview.id;
  if (success && preview.preview && preview.sql === previewSql(preview.preview,preview.page)) await run(preview.sql,preview);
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
    previewTab.sql === previewSql(previewTab.preview,previewTab.page) && !previewTab.pending) {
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

const sessions = engine !== "clickhouse" && !props.node.profile.readOnly;

function canClose(id: string) {
  const tab = queries.value.get(id);
  if (tab?.draft) {
    log.notify({kind:"warning",title:i18n.value.studio.pending});
    return false;
  }
  if (!tab?.transaction && !tab?.pending) return true;
  log.notify({ kind: "warning", title: tab.transaction ? i18n.value.studio.transactionOpen : i18n.value.sql.running });
  return false;
}

async function endSession(tab: SqlTab) {
  const session = tab.session;
  tab.session = undefined;
  tab.transaction = false;
  if (session) await invoke("sql_close_session",{ id: props.node.profile.id, tab: session }).catch(reportError);
}

async function file(write: boolean, tab: SqlTab) {
  const filters = [{ name: "SQL", extensions: ["sql"] }];
  try {
    const path = write ? await save({ defaultPath: tab.name.replace(/\.sql$/i,"")+".sql", filters }) : await open({ filters });
    if (!path) return;
    const sql = await invoke<string>("sql_script_file",{ path, contents: write ? tab.sql : undefined });
    if (write) log.notify({ kind:"success",title:i18n.value.sql.querySaved });
    else newTab(path.split(/[\\/]/).pop(),sql.replace(/^\uFEFF/,""));
  } catch (error) { reportError(error); }
}

async function run(sql: string, tab = activeTab.value, mode: "single" | "editor" | "script" | "plan" | "batch" = "single") {
  if (tab.draft) { log.notify({kind:"warning",title:i18n.value.studio.pending}); return false; }
  if (!available.value || !sql.trim() || tab.pending) return false;
  let steps;
  try { steps = splitScript(sql,engine); }
  catch (error) { reportError(error); return false; }
  if (!steps.length) return false;
  if (steps.length > 1 && (mode === "single" || mode === "editor")) {
    log.notify({ kind:"warning", title:i18n.value.studio.multiple });
    return false;
  }
  if (tab.preview && sql !== previewSql(tab.preview,tab.page)) {
    tab.preview = tab.page = undefined;
    tab.tableSection = undefined;
  }
  const request = crypto.randomUUID();
  const grouped = mode === "plan" || mode === "batch";
  const persistent = sessions && !tab.tableSection && (mode !== "single" || !!tab.session);
  const started = performance.now();
  tab.pending = request;
  view.current = tab.id;
  const output = locate(view.dock, "rows");
  if (!tab.tableSection && output?.active !== "log") showPanel(view.dock, "rows");
  tab.results = [];
  tab.errorOffset = undefined;
  tab.result = null;
  let refresh = false, success = true, bytes = 0;
  async function send(query: string) {
    if (tab.pending !== request) throw new Error(i18n.value.sql.cancelled);
    const result = await executeSql(props.node.profile, tab.session
      ? { kind:"session", tab:tab.session, open:false, sql:query }
      : { kind:"query", sql:query }, request, { namespace: tab.namespace });
    if (tab.pending !== request) throw new Error(i18n.value.sql.cancelled);
    return markRaw(result);
  }
  try {
    if (persistent && !tab.session) {
      tab.session = crypto.randomUUID();
      try {
        await executeSql(props.node.profile,{kind:"session",tab:tab.session,open:true,sql:"SELECT 1"},request,{ namespace: tab.namespace });
      } catch (error) { await endSession(tab); throw error; }
    }
    if (grouped && persistent) { await send("BEGIN"); tab.transaction = true; }
    for (const step of steps) {
      try {
        if (persistent && tab.manual && !tab.transaction && !/^(BEGIN|START TRANSACTION|COMMIT|ROLLBACK|END|ABORT)\b/.test(step.command)) {
          await send("BEGIN");
          tab.transaction = true;
        }
        const stepStarted = performance.now();
        const result = await send(step.sql);
        if (mode === "batch" && result.affected !== 1) throw new Error(i18n.value.studio.changed);
        if (persistent) tab.transaction = transactionState(!!tab.transaction,step.command);
        if (/^(CREATE|ALTER|DROP|RENAME|COMMENT|TRUNCATE|REFRESH|REINDEX|GRANT|REVOKE|COMMIT|END)\b/.test(step.command)) refresh = true;
        tab.result = result;
        tab.executed = step.sql;
        tab.elapsed = Math.round(performance.now() - stepStarted);
        tab.results.push({sql:step.sql,result,elapsed:tab.elapsed});
        bytes += result.rows.reduce((n,row) => n + row.reduce((sum,c) => sum + (c?.length ?? 0)+8,0),0);
        if (bytes > 32000000 || tab.results.length > 100) {
          tab.results.splice(0,tab.results.length-1);
          bytes = 0;
          log.notify({kind:"warning",title:i18n.value.sql.limited});
        }
      } catch (error) {
        if (tab.pending !== request) return false;
        success = false;
        const offset=errorOffset(error,step.sql);
        const start=tab.sql.indexOf(step.sql);
        if (offset!==undefined && start>=0) tab.errorOffset=start+offset;
        tab.results.push({sql:step.sql,result:null});
        if (mode !== "script" || !tab.keepGoing || String(error).startsWith("SSH: ")) throw error;
        reportError(error);
      }
    }
    if (grouped && persistent) { await send("COMMIT"); tab.transaction = false; }
    if (success && tab.result) {
      if (refresh || grouped) log.notify({ kind:"success",title:i18n.value.sql.complete,text:tab.name });
      else log.queryResult(tab.result,performance.now()-started);
    }
    return success;
  } catch (error) {
    if (tab.pending === request) {
      if (grouped && tab.transaction) await send("ROLLBACK").catch(reportError);
      if (!failed(error,true)) reportError(error);
      if (mode !== "script") tab.result = null;
    }
    return false;
  } finally {
    if (grouped) await endSession(tab);
    if (tab.pending === request) {
      view.history.unshift({ name: sql.trim().split("\n")[0].slice(0,100),sql });
      view.history.splice(50);
      tab.pending = null;
      if (refresh && !tab.transaction) void connect();
    }
  }
}

function changePage(page: Page) {
  const tab = activeTab.value;
  if (!tab.preview || tab.pending || !available.value) return;
  tab.page = page;
  tab.sql = previewSql(tab.preview,page);
  void run(tab.sql,tab);
}

async function exportAll(marker: string) {
  const tab = activeTab.value;
  const sql = tab.preview && tab.sql === previewSql(tab.preview,tab.page) ? pageSql(engine,tab.preview,tab.page,true) : tab.executed;
  if (!sql || tab.pending) return;
  const request = crypto.randomUUID();
  try {
    const path = await save({ defaultPath:"query.csv", filters:[{name:"CSV",extensions:["csv"]}] });
    if (!path || tab.pending) return;
    tab.pending = request;
    const report = await executeSql(props.node.profile,{kind:"export",sql,path,marker},request,{ namespace: tab.namespace });
    log.notify({kind:"success",title:i18n.value.sql.exported,text:i18n.value.sql.rows.replace("{n}",String(report.affected))});
  } catch (error) { if (tab.pending === request) reportError(error); }
  finally { if (tab.pending === request) tab.pending = null; }
}

function cancel(tab: SqlTab) {
  if (!tab.pending) return;
  if (tab.transaction) log.notify({kind:"warning",title:i18n.value.studio.interrupted});
  void endSession(tab);
  void cancelSql(tab.pending)
    .then(() => log.notify({ title: i18n.value.sql.cancelled }))
    .catch(reportError);
  tab.pending = null;
  tab.result = null;
}

async function exportCsv(rows: SqlRows["rows"], marker: string, columns: string[]) {
  try {
    const path = await save({ defaultPath: "query.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    const contents = sqlCsv(columns, rows, marker);
    await invoke("sql_write_csv", { path, contents });
    log.record({ kind: "success", title: i18n.value.sql.exported, summary: i18n.value.sql.rows.replace("{n}", String(rows.length)) });
  } catch (error) {
    reportError(error);
  }
}

async function createQuery(item?: SqlHistoryEntry, group?: string) {
  const tab = newTab(item?.name, item?.sql, group);
  await nextTick();
  document.querySelector<HTMLElement>("#sql-panel-" + tab.id + " .cm-content")?.focus();
}
watch([sqlNavigation, available], ([request, ready]) => {
  if (!ready || !request || request.source !== props.node.id) return;
  sqlNavigation.value = undefined;
  const operation = request.action;
  switch (operation.kind) {
    case "pick": openTable(operation.object, "structure"); break;
    case "preview": openTable(operation.object, "data"); break;
    case "edit": editObject(operation.object); break;
    case "table": void tableAction(operation.action, operation.object); break;
    case "create": createObject(operation.schema); break;
  }
}, { immediate: true });
</script>

<template>
  <section class="sql-workspace" aria-label="SQL Manager">
    <component :is="toolPanels.access" v-if="tool?.kind==='access'" :profile="node.profile" :objects="view.objects" @close="tool=undefined" @open="openToolSql" />
    <component :is="toolPanels.monitor" v-if="tool?.kind==='monitor'" :profile="node.profile" @close="tool=undefined" />
    <component :is="toolPanels.backup" v-if="tool?.kind==='backup'" :profile="node.profile" @close="tool=undefined" @open="openRestored" />
    <component :is="toolPanels.sqlite" v-if="tool?.kind==='migrate' || tool?.kind==='maintain'" :profile="node.profile"
      :mode="tool.kind" :object="tool.object" @close="tool=undefined" @open="openToolSql" @pragma="sqlitePragma" @changed="connect()" />
    <component :is="toolPanels.clickhouse" v-if="tool?.object && (tool.kind==='mutations' || tool.kind==='parts')"
      :profile="node.profile" :object="tool.object" :mode="tool.kind" @close="tool=undefined" @open="openToolSql" />
    <component :is="toolPanels.routines" v-if="tool?.kind==='routines' && tool.object" :profile="node.profile" :object="tool.object"
      @close="tool=undefined" @open="openToolSql" @changed="connect()" />
    <component :is="toolPanels.diagram" v-if="tool?.kind==='diagram'" :profile="node.profile" :objects="view.objects" :selected="tool.object"
      @close="tool=undefined" @open="openToolSql" />
    <component :is="toolPanels.profile" v-if="tool?.kind==='profile'" :profile="node.profile" :query="tool.query ?? ''"
      @close="tool=undefined" @open="openToolSql" />
    <component :is="toolPanels.sync" v-if="tool?.kind==='sync'" :node="node" :objects="view.objects" :selected="tool.object"
      @close="tool=undefined" @open="openToolSql" @changed="connect()" />
    <component :is="toolPanels.transfer" v-if="tool?.kind==='transfer'" :profile="node.profile" :objects="view.objects" :selected="tool.object"
      :query="tool.query" @close="tool=undefined" @changed="connect()" />
    <SqlToolDialog v-if="related" :title="i18n.second.related" @close="related=undefined">
      <button v-for="(journey,i) in related" :key="i" class="btn btn-secondary" @click="openToolSql(journey.sql)">{{journey.name}}</button>
    </SqlToolDialog>
    <SqlChange v-if="dropping" :title="i18n.studio.dropTable + ' · ' + dropping.schema + '.' + dropping.name"
      :sql="dropSql" :confirm="dropping.name" :confirm-label="i18n.studio.tableMenu.drop" :disabled="!available || node.profile.readOnly"
      @close="dropping = undefined" @submit="confirmDrop" />
    <SqlTableEditor v-if="editTable && view.selected && view.columns" :engine="engine" :object="view.selected"
      :columns="view.columns" :disabled="!available" @close="editTable=false" @submit="submitTable" />
    <SqlDataEditor v-if="dataEditor && editableData" :data="editableData" :action="dataEditor.action"
      :original="dataEditor.original" :disabled="!available" @close="dataEditor = undefined" @submit="submitData" />
    <SqlDesigner v-if="designer && view.connected" :profile="node.profile" :schema="designer.schema" :schemas="schemas"
      :object="designer.object" :columns="view.columns" :disabled="!available || !!view.columnRequest"
      @close="designer = undefined" @submit="submitDesign" />

    <SqlDock ref="dock" :can-close="canClose" :view="view" :source="node.id" :focus-editor="focusTable"
      @create="createQuery(undefined, $event)" @close="closeTab" @select="restoreTableSelection">
      <template #actions="{ id }">
        <button v-if="id === 'log' && log.entries.length" class="toolbar-btn sql-clear-log"
          :title="i18n.sql.clearLog" :aria-label="i18n.sql.clearLog" @click="log.clear"><MailIcon name="trash" /></button>
      </template>
      <template #default="{ id }">
        <div v-if="id === 'history'" class="sql-history">
          <button v-for="(item, index) in view.history" :key="index" class="toolbar-btn" @click="createQuery(item)">{{ item.name }}</button>
          <p v-if="!view.history.length" class="sql-hint">{{ i18n.sql.noQueries }}</p>
        </div>
        <SqlLog v-else-if="id === 'log'" :entries="log.entries" />
        <div v-else-if="id === 'structure'" class="sql-result-pane">
          <template v-if="view.selected">
            <div class="sql-strip sql-inspector">
              <button v-for="section in availableSections" :key="section" class="toolbar-btn" :aria-pressed="section === view.section"
                :disabled="!available" @click="inspect(view.selected,section)">
                {{ i18n.studio.section[section] }}
                <LoadingSpinner v-if="view.columnRequest && section === view.section" :label="i18n.sql.running" />
              </button>
              <button v-if="view.section === 'columns' && view.columns" class="toolbar-btn compare" :aria-pressed="comparing"
                @click="comparing = !comparing">{{ i18n.studio.compare }}</button>
              <button v-if="!node.profile.readOnly && view.selected.kind==='table' && view.columns && !view.columns.truncated"
                class="toolbar-btn edit-table" :disabled="!available" @click="editTable=true">{{ i18n.studio.editTable }}</button>
              <button v-if="engine==='postgres' && (view.selected.kind==='function' || view.selected.kind==='procedure')" class="toolbar-btn routine-edit"
                :disabled="!available" @click="tool={kind:'routines',object:view.selected}">{{i18n.second.routines}}</button>
              <button v-if="engine==='sqlite' && view.selected.kind==='table' && !node.profile.readOnly" class="toolbar-btn sqlite-migrate"
                :disabled="!available" @click="tool={kind:'migrate',object:view.selected}">{{i18n.second.migrate}}</button>
              <template v-if="engine==='clickhouse' && view.selected.kind==='table'">
                <button v-for="kind in (['parts','mutations'] as const)" :key="kind" class="toolbar-btn"
                  :class="'ch-'+kind" :disabled="!available" @click="tool={kind,object:view.selected}">{{i18n.second[kind]}}</button>
              </template>
              <button v-if="sourceSql" class="btn btn-secondary" @click="newTab(label(view.selected),sourceSql)">{{ i18n.studio.openSql }}</button>
              <button v-if="!node.profile.readOnly || isRelation(view.selected)" class="toolbar-btn" :disabled="!available"
                @click="editObject(view.selected)"><MailIcon name="pen" :size="13" />{{ i18n.studio.actions }}</button>
            </div>
            <SqlCompare v-if="!view.columnRequest && comparing && view.columns" :object="view.selected" :columns="view.columns" :objects="view.objects"
              :profile="node.profile" @error="reportError" @close="comparing=false" @open="newTab(i18n.studio.compare,$event)" />
            <SqlRelations v-else-if="view.section === 'relations' && view.details" :result="view.details"
              :engine="engine" :objects="view.objects" @pick="pickObject" @open="newTab('JOIN',$event)" />
            <pre v-else-if="sourceSql" class="sql-source" tabindex="0">{{ sourceSql }}</pre>
            <SqlResultTable v-else-if="view.details" :result="view.details" structure />
          </template>
          <button v-else class="toolbar-btn sql-choose" @click="revealNavigator">
            <MailIcon name="database" />{{ i18n.sql.chooseObject }}
          </button>
        </div>
        <SqlOutput v-else-if="id === 'rows' && !activeTab.tableSection"
            v-model:show-value="showValue" :tab="activeTab" :available="available" :data="editableData"
            :related="!!activeTab.preview && activeTab.preview.kind === 'table' && engine !== 'clickhouse'"
            @grid="startGrid" @export="exportCsv" @related="relatedRows" @all="exportAll" @page="changePage"
            @apply="applyGrid" @change="(action, original) => dataEditor = { action, original }" />
        <template v-else-if="queries.get(id)?.tableSection">
          <section v-if="id === activeTab.id && activeTab.preview" class="sql-table-pane" :aria-label="i18n.sqlConsole.tablePreview">
            <header class="sql-table-title">
              <MailIcon name="grid" :size="18" />
              <strong :title="activeTab.preview.schema + '.' + activeTab.preview.name">{{ activeTab.preview.name }}</strong>
              <span class="sql-table-schema">{{ activeTab.preview.schema }}</span>
              <LoadingSpinner v-if="relationRequest?.tabId === activeTab.id" :label="i18n.sql.running" />
              <button class="toolbar-btn open-preview-sql" :title="i18n.sqlConsole.openEditor"
                :aria-label="i18n.sqlConsole.openEditor" @click="openPreviewSql(activeTab)"><MailIcon name="terminal" /><span>{{ i18n.sqlConsole.openEditor }}</span></button>
            </header>
            <div class="sql-table-tabs" :aria-label="i18n.sqlConsole.tablePreview">
              <button v-for="part in tableSections" :key="part" class="toolbar-btn" :data-section="part"
                :disabled="part === 'ddl' && !sections(engine, activeTab.preview).includes('source')"
                :aria-pressed="activeTab.tableSection === part" @click="selectTableSection(activeTab, part)">
                <MailIcon :name="part === 'data' ? 'grid' : part === 'structure' ? 'schema' : 'terminal'" />
                {{ tableLabels[part] }}
              </button>
            </div>
            <SqlOutput v-if="activeTab.tableSection === 'data'" :loading="tableInspecting && !activeTab.result"
            v-model:show-value="showValue" :tab="activeTab" :available="available" :data="editableData"
            :related="!!activeTab.preview && activeTab.preview.kind === 'table' && engine !== 'clickhouse'"
            @grid="startGrid" @export="exportCsv" @related="relatedRows" @all="exportAll" @page="changePage"
            @apply="applyGrid" @change="(action, original) => dataEditor = { action, original }" />
            <SqlResultTable v-else-if="activeTab.tableSection === 'structure' && !tableInspecting && view.columns && selectedKey === objectKey(activeTab.preview)"
              :result="view.columns" structure />
            <pre v-else-if="activeTab.tableSection === 'ddl' && sourceSql && selectedKey === objectKey(activeTab.preview)"
              class="sql-table-ddl" tabindex="0">{{ sourceSql }}</pre>
            <div v-if="activeTab.tableSection === 'data' || (activeTab.tableSection === 'ddl' && sourceSql)" class="sql-table-query">
              <code v-if="activeTab.tableSection === 'data'" :title="activeTab.sql">{{ activeTab.sql }}</code>
              <button class="toolbar-btn" :title="i18n.sql.copyValue" :aria-label="i18n.sql.copyValue"
                @click="copySql(activeTab.tableSection === 'ddl' ? sourceSql : activeTab.sql)"><MailIcon name="copy" /></button>
            </div>
            <div v-if="activeTab.tableSection !== 'data' && tableInspecting" class="sql-hint">
              <LoadingSpinner :label="i18n.sql.running" />
            </div>
          </section>
        </template>
        <SqlQueryPane v-else-if="!isTool(id)" :tab="queries.get(id)!" :available="available" :schema="completion"
          :node="node" :sources="sources" :online="view.connected" :connecting="!!view.connectRequest || retrying || disconnecting" :searching="!!jumpRequest"
          :connection-status="connectionStatus" :location="location" :schemas="schemas" :active-schema="queries.get(id)!.namespace ?? ''"
          :history="view.history" :engine="node.profile.engine" :sessions="sessions"
          @run="(s,t) => run(s,t,'editor')" @script="(s,t) => run(s,t,'script')"
          @file="file" @profile="(query:string) => tool={kind:'profile',query}" @jump="jumpToObject"
          @cancel="cancel" @explain="explain" @source="emit('selectSource', $event)" @namespace="selectSchema"
          @history="createQuery($event)" @navigator="revealNavigator"
          @settings="sqlSettings = { node }" @connect="connect()" @disconnect="disconnect">
          <template #tools="{ close }">
            <button v-for="kind in advanced" :key="kind" class="ctx-item" :disabled="!available"
              @click="close(); manage(kind)">{{ i18n.second[kind] }}</button>
            <div v-if="tools.length" class="ctx-separator" role="separator" />
            <button v-for="item in tools" :key="item.name" class="ctx-item" :disabled="!available"
              @click="close(); showTool(item)">{{ i18n.studio[item.name] }}</button>
          </template>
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
.result-sets { max-height: 70px; overflow:auto; flex-shrink:0; }
.sql-history button { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sql-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
}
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
.sql-choose { align-self: flex-start; margin: 8px; }
.sql-clear-log { margin-left: auto; }
.sql-history { flex: 1; overflow: auto; padding: 3px 6px; }
.sql-history button { display: block; width: 100%; text-align: left; }
.sql-hint { color: var(--text-secondary); }
.sql-hint { padding: 7px 8px; }
.sql-workspace :is(button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.sql-table-pane { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.sql-table-title, .sql-table-tabs { flex: none; display: flex; align-items: center; gap: 7px; padding: 5px 9px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-secondary); }
.sql-table-title > .mi { color: var(--blue); }
.sql-table-title strong, .sql-table-schema { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sql-table-schema { color: var(--text-secondary); font-family: var(--font-mono); font-size: var(--font-size-xs); }
.open-preview-sql { flex: none; margin-inline-start: auto; display: inline-flex; gap: 4px; white-space: nowrap; }
.sql-table-tabs { overflow-x: auto; padding-block: 0; gap: 3px; }
.sql-table-tabs button { display: inline-flex; flex: none; align-items: center; gap: 4px; padding: 5px 8px; border-bottom: 2px solid transparent; border-radius: 0; white-space: nowrap; }
.sql-table-tabs button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
.sql-table-query { display: flex; flex: none; align-items: center; gap: 6px; padding: 3px 8px; border-top: 1px solid var(--border-subtle); background: var(--bg-secondary); }
.sql-table-query code { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: var(--font-size-xs) var(--font-mono); color: var(--accent); }
.sql-table-query button { margin-inline-start: auto; }
.sql-table-ddl { flex: 1; margin: 0; min-height: 0; padding: 10px 12px; overflow: auto; font: var(--font-size-diff)/1.5 var(--font-mono); user-select: text; }
@container (max-width: 420px) { .open-preview-sql span { display: none; } }
</style>
