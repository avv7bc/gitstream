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
import { monitorSqlConnection, resetSqlConnection, makeSqlTab, sqlWorkspace, type SqlHistoryEntry, type SqlTab } from "@/composables/useSqlWorkspace";
import { sqlCsv } from "@/utils/sqlRows";
import type { SqlNode, SqlProfile } from "@/utils/sourceTree";
import MailIcon from "@/components/mail/MailIcon.vue";
import { design, draft, isRelation, label, objectKey, qualified, sections, toolsFor, type TableMenuAction } from "@/utils/sqlStudio";
import { tableData, type Row, type DataAction } from "@/utils/sqlData";
import SqlChange from "./SqlChange.vue";
import SqlTableEditor from "./SqlTableEditor.vue";
import SqlGridEditor from "./SqlGridEditor.vue";
import SqlDataEditor from "./SqlDataEditor.vue";
import SqlCompare from "./SqlCompare.vue";
import SqlRelations from "./SqlRelations.vue";
import SqlExplorer from "./SqlExplorer.vue";
import { closePanel, isTool, locate, showPanel, showStructure } from "@/utils/sqlDock";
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
const relationRequest=ref<string>();
const advanced = computed<Tool[]>(()=>{
  const items:Tool[]=["backup","sync","transfer"];
  if (engine==="postgres") items.push("access");
  if (engine==="sqlite") items.push("maintain");
  else items.push("monitor");
  if (engine!=="clickhouse") items.push("diagram");
  return items;
});
function manage(event:Event) {
  const select=event.target as HTMLSelectElement;
  const kind=advanced.value.find(value=>value===select.value);
  select.value="";
  if (kind) tool.value={kind,object:activeTab.value.preview ?? view.selected ?? undefined,
    query: activeTab.value.executed ?? activeTab.value.sql};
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
  if (relationRequest.value) void cancelSql(relationRequest.value);
  const request=relationRequest.value=crypto.randomUUID();
  try {
    const result=requireFull(await executeSql(props.node.profile,{kind:"details",schema:table.schema,table:table.name,objectKind:table.kind,objectId:table.id,section:"relations"},request));
    if (relationRequest.value!==request || !tab.result) return;
    const queries=joins(engine,result.rows).flatMap(link=>{
      const sql=linkRows(engine,link,table,row,tab.result!.columns);
      if (!sql) return [];
      const target=relationName(link.child)===relationName(table)?link.parent:link.child;
      return [{name:relationName(target),sql}];
    });
    if (queries.length) related.value=queries;
    else log.notify({kind:"info",title:i18n.value.studio.missing});
  } catch(error) {if(relationRequest.value===request)reportError(error);}
  finally {if(relationRequest.value===request)relationRequest.value=undefined;}
}
onUnmounted(()=>{if(relationRequest.value) void cancelSql(relationRequest.value);});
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

const matches = ref<SqlObject[]>();
const searchTerm = ref("");
const searchMore = ref(false);
const searching = ref<string>();
async function search(term: string, jump = false, append = false) {
  if (searching.value) void cancelSql(searching.value);
  const request = crypto.randomUUID();
  searching.value = request;
  searchTerm.value = term.trim().replaceAll('"',"").replaceAll("`","");
  showPanel(view.dock,"objects");
  if (!append) matches.value = undefined;
  if (!searchTerm.value) { searching.value = undefined; return; }
  try {
    const found = matches.value?.slice() ?? [];
    const response = await executeSql(props.node.profile,{kind:"search",term:searchTerm.value,offset:found.length},request);
    if (searching.value !== request) return;
    for (const [schema,name,kind,id,detail] of response.rows) {
      if (schema && name && kind) found.push({schema,name,kind,id:id ? Number(id) : undefined,detail:detail ?? ""});
    }
    matches.value = found;
    searchMore.value = response.truncated;
    if (!found.length) log.notify({kind:"info",title:i18n.value.studio.missing});
    if (jump) {
      const term = searchTerm.value.toLowerCase();
      const exact = found.filter(o => [o.name,o.schema+"."+o.name].some(n => n.toLowerCase()===term));
      if (exact.length===1) pickObject(exact[0]);
    }
  } catch(error) { if (searching.value === request) reportError(error); }
  finally { if (searching.value === request) searching.value=undefined; }
}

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

function pickObject(object: SqlObject, fromTree = false) {
  showStructure(view.dock, fromTree && isRelation(object));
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
  if (action === "open") return preview(table);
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
    matches.value = matches.value?.filter(item => objectKey(item) !== objectKey(table));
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
  if (tab) void endSession(tab);
}

async function preview(object: SqlObject) {
  if (!available.value) return;
  if (!isRelation(object)) {
    pickObject(object);
    return;
  }
  const key = objectKey(object);
  if (selectedKey.value !== key || !view.columns) {
    // A double-click can arrive while the first click is still loading the primary key.
    const current = view.current;
    const pending = selectedKey.value === key && view.columnRequest && columnLoad;
    const request = pending || inspect(object, "columns");
    await request;
    if (columnLoad !== request || !available.value || selectedKey.value !== key || view.current !== current) return;
  }
  const keys = view.columns ? tableData(engine, object, view.columns).keys : [];
  const page = firstPage(keys);
  const tab = newTab(object.name, previewSql(object,page));
  tab.page = page;
  tab.preview = object;
  void run(tab.sql, tab);
}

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
  if (tab.preview && sql !== previewSql(tab.preview,tab.page)) tab.preview = tab.page = undefined;
  const request = crypto.randomUUID();
  const grouped = mode === "plan" || mode === "batch";
  const persistent = sessions && (mode !== "single" || !!tab.session);
  const started = performance.now();
  tab.pending = request;
  view.current = tab.id;
  const output = locate(view.dock, "rows");
  if (tab.preview || output?.active !== "log") showPanel(view.dock, "rows");
  tab.results = [];
  tab.errorOffset = undefined;
  tab.result = null;
  let refresh = false, success = true, bytes = 0;
  async function send(query: string) {
    if (tab.pending !== request) throw new Error(i18n.value.sql.cancelled);
    const result = await executeSql(props.node.profile, tab.session
      ? { kind:"session", tab:tab.session, open:false, sql:query }
      : { kind:"query", sql:query }, request);
    if (tab.pending !== request) throw new Error(i18n.value.sql.cancelled);
    return markRaw(result);
  }
  try {
    if (persistent && !tab.session) {
      tab.session = crypto.randomUUID();
      try {
        await executeSql(props.node.profile,{kind:"session",tab:tab.session,open:true,sql:"SELECT 1"},request);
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
    const report = await executeSql(props.node.profile,{kind:"export",sql,path,marker},request);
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
</script>

<template>
  <section class="sql-workspace" aria-label="SQL Manager">
    <div class="panel-title-bar sql-title">
      <MailIcon name="database" :size="15" />
      <span class="panel-title">SQL Manager</span>
      <span class="sql-source-name" :title="node.name">{{ node.name }}</span>
      <span class="sql-location" :title="location">{{ location }}</span>
      <span v-if="node.profile.readOnly" class="sql-read-only">{{ i18n.sql.readOnly }}</span>
      <span class="sql-status" :class="{ connected: view.connected }" role="status" :title="connectionStatus">{{ connectionStatus }}</span>
      <button v-if="view.connected || view.connectRequest || retrying" class="btn btn-secondary" @click="disconnect">{{ i18n.sql.disconnect }}</button>
      <button v-else class="btn btn-secondary" :disabled="disconnecting" @click="connect()">{{ i18n.sql.connect }}</button>
      <select class="sql-field sql-manage" :aria-label="i18n.second.manage" :title="i18n.second.manage" :disabled="!available" @change="manage">
        <option value="">{{i18n.second.manage}}</option><option v-for="kind in advanced" :key="kind" :value="kind">{{i18n.second[kind]}}</option>
      </select>
      <button class="btn btn-secondary" :aria-label="i18n.sql.settings" :title="i18n.sql.settings" @click="sqlSettings = { node }">
        <MailIcon name="settings" /><span>{{ i18n.sql.settings }}</span>
      </button>
      <button id="sql-tabs-menu" class="toolbar-btn" :aria-label="i18n.sql.tabs" :title="i18n.sql.tabs" @click="dock?.openMenu($event)">
        <MailIcon name="layers" /><span>{{ i18n.sql.tabs }}</span><MailIcon name="down" :size="12" />
      </button>
    </div>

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

    <SqlDock ref="dock" :can-close="canClose" :view="view" :source="node.id" @create="createQuery(undefined, $event)" @close="closeTab">
      <template #actions="{ id }">
        <template v-if="id === 'objects'">
          <button v-if="!node.profile.readOnly" class="toolbar-btn studio-create" :disabled="!available"
            :title="i18n.studio.create" :aria-label="i18n.studio.create" @click="createObject()"><MailIcon name="plus" /></button>
          <button class="toolbar-btn sql-refresh" :disabled="!!view.connectRequest || retrying"
            :title="i18n.sql.refresh" :aria-label="i18n.sql.refresh" @click="connect()"><MailIcon name="fetch" /></button>
        </template>
        <button v-if="id === 'log' && log.entries.length" class="toolbar-btn sql-clear-log"
          :title="i18n.sql.clearLog" :aria-label="i18n.sql.clearLog" @click="log.clear"><MailIcon name="trash" /></button>
      </template>
      <template #default="{ id }">
        <SqlExplorer v-if="id === 'objects'" :profile="node.profile" :objects="matches ?? view.objects" :selected="view.selected"
          :term="searchTerm" @search="search"
          :available="available" :loading="!!view.connectRequest || retrying" :more="matches ? searchMore : view.moreObjects"
          @create="createObject" @edit="editObject" @table-action="tableAction" @preview="preview"
          @pick="pickObject($event, true)" @refresh="matches ? search(searchTerm,false,$event) : connect($event)" />
        <div v-else-if="id === 'history'" class="sql-history">
          <button v-for="(item, index) in view.history" :key="index" class="toolbar-btn" @click="createQuery(item)">{{ item.name }}</button>
          <p v-if="!view.history.length" class="sql-hint">{{ i18n.sql.noQueries }}</p>
        </div>
        <SqlLog v-else-if="id === 'log'" :entries="log.entries" />
        <div v-else-if="id === 'structure'" class="sql-result-pane">
          <template v-if="view.selected">
            <div class="sql-strip sql-inspector">
              <button v-for="section in availableSections" :key="section" class="toolbar-btn" :aria-pressed="section === view.section"
                :disabled="!available" @click="inspect(view.selected,section)">{{ i18n.studio.section[section] }}</button>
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
          <div v-if="(activeTab.results?.length ?? 0)>1 && !activeTab.pending" class="sql-strip result-sets">
            <button v-for="(set,i) in activeTab.results" :key="i" class="toolbar-btn" :disabled="!set.result"
              :aria-pressed="set.result === activeTab.result" :title="set.sql.slice(0,200)"
              @click="activeTab.result=set.result; activeTab.executed=set.sql; activeTab.elapsed=set.elapsed">{{ i+1 }} · {{ set.sql.slice(0,24) }}</button>
          </div>
          <p v-if="activeTab.pending" class="sql-hint" role="status">{{ i18n.sql.running }}</p>
          <SqlGridEditor v-else-if="activeTab.draft" :draft="activeTab.draft" :disabled="!available"
            @reset="activeTab.draft=undefined" @apply="applyGrid" />
          <SqlResultTable v-else-if="activeTab.result" v-model:show-value="showValue" v-model:column-view="activeTab.resultColumns" @grid="startGrid" :result="activeTab.result" :data="editableData" @export="exportCsv" :key="activeTab.id"
            :elapsed="activeTab.elapsed" :source="activeTab.preview ? activeTab.preview.schema + '.' + activeTab.preview.name : undefined"
            :server="activeTab.preview && activeTab.sql === previewSql(activeTab.preview,activeTab.page) ? activeTab.page : undefined"
            :stream="!activeTab.transaction && /^\s*(select|with|values)\b/i.test(activeTab.executed ?? '')"
            :related="!!activeTab.preview && activeTab.preview.kind==='table' && engine!=='clickhouse'"
            @related="relatedRows" @all="exportAll" @page="changePage"
            @change="(action, original) => dataEditor = { action, original }" />
          <p v-else class="sql-hint">{{ i18n.sql.noResult }}</p>
        </div>
        <SqlQueryPane v-else-if="!isTool(id)" :tab="queries.get(id)!" :available="available" :schema="completion"
          :engine="node.profile.engine" :sessions="sessions" @run="(s,t) => run(s,t,'editor')"
          @script="(s,t) => run(s,t,'script')" @file="file" @profile="(query:string) => tool={kind:'profile',query}" @jump="search($event,true)" @cancel="cancel" @explain="explain">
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
.result-sets { max-height: 70px; overflow:auto; flex-shrink:0; }
.sql-title { gap: 6px; min-height: 31px; white-space: nowrap; overflow-x: auto; color: var(--text-secondary); font-size: var(--font-size-xs); }
.sql-title .mi { color: var(--accent); }
.sql-title > * { flex-shrink: 0; }
.sql-source-name, .sql-location, .sql-history button {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sql-title .sql-source-name { max-width: 20%; flex-shrink: 1; font-size: var(--font-size-sm); color: var(--text-primary); }
.sql-title .sql-location { flex: 1 1 8em; padding-left: 8px; border-left: 1px solid var(--border-subtle); }
.sql-manage { width: 14em; }
.sql-status.connected { color: var(--green); }
@container (max-width: 980px) {
  .sql-title button span { display: none; }
}
@container (max-width: 770px) {
  .sql-title .panel-title { display: none; }
  .sql-status { font-size: 0; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
}
@container (max-width: 560px) {
  .sql-title .sql-manage { width: 28px; color: transparent; }
  .sql-manage option { color: var(--text-primary); }
}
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
</style>
