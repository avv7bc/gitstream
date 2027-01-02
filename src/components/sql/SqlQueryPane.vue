<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { bindParameters,parameters,queryRelations,type Parameter } from "@/utils/sqlEditorTools";
import { showSqlToast } from "@/composables/useToast";
import SqlToolDialog from "./SqlToolDialog.vue";
import type { SqlTab } from "@/composables/useSqlWorkspace";
import type { SqlEngine } from "@/utils/sourceTree";
import { useI18n } from "@/composables/useI18n";
import MailIcon from "@/components/mail/MailIcon.vue";
import LoadingSpinner from "@/components/LoadingSpinner.vue";
import SqlEngineIcon from "./SqlEngineIcon.vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import type { SqlNode } from "@/utils/sourceTree";
import { sqlEngineNames } from "@/composables/useSqlSources";
import type { SqlHistoryEntry } from "@/composables/useSqlWorkspace";
import SqlEditor from "./SqlEditor.vue";

const props = defineProps<{
  tab: SqlTab;
  available: boolean;
  schema: Record<string, string[]>;
  engine: SqlEngine;
  sessions: boolean;
  node: SqlNode;
  sources: SqlNode[];
  online: boolean;
  connecting: boolean;
  searching: boolean;
  connectionStatus: string;
  location: string;
  schemas: string[];
  activeSchema: string;
  history: SqlHistoryEntry[];
}>();
const emit = defineEmits<{
  profile: [sql:string]; script: [sql: string, tab: SqlTab]; jump: [term: string]; file: [write: boolean,tab: SqlTab];
  run: [sql: string, tab: SqlTab]; cancel: [tab: SqlTab]; explain: [query: string];
  history: [item: SqlHistoryEntry]; source: [source: SqlNode]; namespace: [schema: string, tab: SqlTab];
  connect: []; disconnect: []; settings: []; navigator: [] }>();
const { i18n } = useI18n();
const consoleLabels = computed(() => i18n.value.sqlConsole);
type MenuKind = "run" | "more" | "templates" | "goto" | "tools" | "history" | "source" | "schema" | "tx";
const menu = ref<{ kind: MenuKind; x: number; y: number } | null>(null);
const menuElement = useMenuPosition(menu);
let trigger: HTMLElement | null = null;
const canRun = computed(() => props.available && !props.tab.pending && !!props.tab.sql.trim());
const label = computed(() => props.tab.pending ? i18n.value.sql.cancel : props.online || props.connecting ? i18n.value.sql.run : i18n.value.sql.connect);
const queryText = () => editor.value?.selectedQuery().trim() || props.tab.sql;
const selectedSchema = computed(() => props.activeSchema
  || props.schemas.find(schema => schema === props.node.profile.database)
  || props.schemas.find(schema => schema === (props.engine === "sqlite" ? "main" : "public"))
  || props.schemas[0] || "");


function switchMenu(kind: MenuKind, button?: HTMLElement) {
  if (button && menu.value?.kind === kind) return closeMenu();
  trigger = button ?? trigger;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  menu.value = { kind, x: rect.left, y: rect.bottom + 3 };
}

watch(menu, value => {
  if (!value) return;
  menuElement.value?.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)")?.focus({ preventScroll: true });
}, { flush: "post" });

function closeMenu(restore = false) {
  menu.value = null;
  if (restore) trigger?.focus({ preventScroll: true });
  trigger = null;
}

function menuKey(event: KeyboardEvent) {
  if (event.key === "Escape" || event.key === "Tab") {
    closeMenu(true);
    return;
  }
  if (!(event.key === "ArrowUp" || event.key === "ArrowDown") || event.target instanceof HTMLInputElement) return;
  const items = [...(menuElement.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
}

function openMenu(kind: MenuKind, event: MouseEvent) {
  switchMenu(kind, event.currentTarget as HTMLElement);
}

function runOrConnect() {
  if (props.tab.pending) emit("cancel", props.tab);
  else if (!props.online && !props.connecting) emit("connect");
  else if (canRun.value) editor.value?.run();
}

function goLine() {
  closeMenu();
  editor.value?.navigateLine(line.value || 1);
}

function useTemplate(sql: string) {
  props.tab.sql = sql;
  closeMenu();
  nextTick(() => editor.value?.focus());
}

function shortcuts(event: KeyboardEvent) {
  if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey)) return;
  const key = event.code;
  if (event.altKey && key === "KeyL" && !props.tab.pending && props.tab.sql.trim()) void format();
  else if (event.altKey && key === "KeyE") switchMenu("history", historyButton.value?.offsetWidth ? historyButton.value : moreButton.value);
  else if (!event.altKey && !event.shiftKey && key === "KeyS") emit("file", true, props.tab);
  else if (!event.altKey && !event.shiftKey && key === "KeyG") switchMenu("goto", moreButton.value);
  else return;
  event.preventDefault();
  event.stopPropagation();
}
const editor = ref<InstanceType<typeof SqlEditor>>();
const point = ref("sp1");
const line = ref(1);
const historyButton = ref<HTMLButtonElement>();
const moreButton = ref<HTMLButtonElement>();
const editing=ref<{sql:string;script:boolean; values:Parameter[]}>();
const completion=computed(()=>{
  const schema={...props.schema};
  for (const {name,alias} of queryRelations(props.tab.sql,props.engine)) {
    if (alias) schema[alias]=schema[name] ?? schema[name.toLowerCase()] ?? [];
  }
  return schema;
});
const templates=computed(()=>{
  const relations = Object.keys(props.schema);
  const namespace = selectedSchema.value;
  const q = relations.find(name => namespace && name.startsWith(namespace + "."))
    ?? relations.find(name => name.includes(".")) ?? relations[0] ?? "table_name";
  const table=q.split(".").map(n=>'"'+n.replaceAll('"','""')+'"').join(".");
  return {
    "SELECT … WHERE":`SELECT * FROM ${table}\nWHERE id = :id;`,
    "COUNT / GROUP BY":`SELECT column_name, COUNT(*) AS quantity\nFROM ${table}\nGROUP BY column_name;`,
    "INSERT":`INSERT INTO ${table} (column_name) VALUES (:value);`,
    "WITH … SELECT":`WITH source AS (SELECT * FROM ${table})\nSELECT * FROM source;`,
  };
});
async function format() {
  try {
    const { formatSql } = await import("@/utils/sqlFormat");
    props.tab.sql = formatSql(props.tab.sql, props.engine);
  } catch(error) { showSqlToast({kind:"error",title:i18n.value.sql.error,text:String(error)}); }
}
function query(sql:string,script=false) {
  if (!props.available || props.tab.pending || !sql.trim()) return;
  const names=parameters(sql,props.engine);
  if (names.length) {
    editing.value={sql,script,values:names.map(name=>({name,kind:"text",value:""}))};
    return;
  }
  if (script) emit("script",sql,props.tab);
  else emit("run",sql,props.tab);
}
function applyParameters() {
  const form=editing.value;
  if (!form) return;
  try {
    const bound=bindParameters(form.sql,props.engine,form.values);
    editing.value=undefined;
    if (form.script) emit("script",bound,props.tab);
    else emit("run",bound,props.tab);
  } catch(error) {showSqlToast({kind:"error",title:i18n.value.sql.error,text:String(error)});}
}
</script>

<template>
  <div class="sql-editor-pane" @keydown="shortcuts">
    <div class="sql-console-toolbar" role="toolbar" :aria-label="i18n.sql.editor">
      <div class="run-group" :class="{ 'run-busy': tab.pending }">
        <button class="toolbar-btn run-query" :title="label + (online && !tab.pending ? ' (Ctrl+Enter)' : '')"
          :aria-label="label" :disabled="!tab.pending && (connecting || (online && !canRun))" @click="runOrConnect">
          <MailIcon :name="tab.pending ? 'stop' : 'play'" :size="15" /><span>{{ label }}</span>
        </button>
        <button class="toolbar-btn run-options" :aria-label="consoleLabels.runOptions" :title="consoleLabels.runOptions"
          :aria-expanded="menu?.kind === 'run'" @click="openMenu('run', $event)"><MailIcon name="down" :size="12" /></button>
      </div>
      <span class="toolbar-rule" />
      <button class="toolbar-btn sql-tool-button plan-button" :title="i18n.studio.explain" :aria-label="i18n.studio.explain"
        :disabled="!canRun" @click="emit('explain', queryText())"><MailIcon name="schema" :size="16" /></button>
      <button class="toolbar-btn sql-tool-button format-sql" :title="i18n.second.format + ' (Ctrl+Alt+L)'" :aria-label="i18n.second.format"
        :disabled="!!tab.pending || !tab.sql.trim()" @click="format"><MailIcon name="format" :size="16" /></button>
      <button ref="historyButton" class="toolbar-btn sql-tool-button sql-query-history" :title="i18n.sql.history + ' (Ctrl+Alt+E)'"
        :aria-label="i18n.sql.history" :aria-expanded="menu?.kind === 'history'" @click="openMenu('history', $event)"><MailIcon name="history" :size="16" /></button>
      <button ref="moreButton" class="toolbar-btn sql-tool-button sql-query-more" :title="consoleLabels.other" :aria-label="consoleLabels.other"
        :aria-expanded="menu?.kind === 'more'" @click="openMenu('more', $event)"><MailIcon name="more" :size="16" /></button>
      <span class="toolbar-spacer" />
      <button v-if="sessions" class="toolbar-btn tx-button" :title="consoleLabels.transactions" :aria-label="consoleLabels.transactions"
        :class="{ 'in-transaction': tab.transaction }" :aria-expanded="menu?.kind === 'tx'" @click="openMenu('tx', $event)">
        <span>{{ tab.manual ? consoleLabels.manual : consoleLabels.auto }}</span><MailIcon name="down" :size="12" />
      </button>
      <button class="toolbar-btn source-button" :title="location + ' · ' + connectionStatus" :aria-label="consoleLabels.source + ' · ' + node.name"
        :aria-expanded="menu?.kind === 'source'" @click="openMenu('source', $event)">
        <SqlEngineIcon :engine="engine" />
        <span class="source-label">{{ node.name }}</span>
        <LoadingSpinner v-if="connecting || searching" :label="searching ? i18n.sql.running : connectionStatus" />
        <span v-else class="connection-dot" :class="{ connected: online }" role="status" :aria-label="connectionStatus" />
        <MailIcon name="down" :size="11" />
      </button>
      <span v-if="schemas.length" class="namespace-control">
        <span aria-hidden="true">/</span>
        <button class="toolbar-btn namespace-button" :title="consoleLabels.schema" :aria-label="consoleLabels.schema"
          :aria-expanded="menu?.kind === 'schema'" @click="openMenu('schema', $event)">
          <span>{{ activeSchema || consoleLabels.schemaDefault }}</span><MailIcon name="down" :size="11" />
        </button>
      </span>
      <button class="toolbar-btn sql-tool-button settings-button" :title="i18n.sql.settings"
        :aria-label="i18n.sql.settings" @click="emit('settings')"><MailIcon name="settings" :size="16" /></button>
    </div>
    <SqlEditor ref="editor" v-model="tab.sql" :engine="engine" :title="i18n.sql.editor" :schema="completion"
      @run="query" @script="query($event, true)" />
    <Teleport v-if="menu" to="body">
      <div class="ctx-backdrop" @pointerdown="closeMenu()" @contextmenu.prevent="closeMenu()" />
      <div ref="menuElement" class="ctx-menu console-menu" :class="'menu-' + menu.kind"
        :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @keydown.stop="menuKey" @contextmenu.prevent>
        <template v-if="menu.kind === 'run'">
          <button class="ctx-item ctx-item--keyed" :disabled="!canRun" @click="closeMenu(); editor?.run()">
            {{ i18n.sql.run }}<span class="ctx-hotkey">Ctrl+Enter</span>
          </button>
          <button class="ctx-item ctx-item--keyed run-script" :disabled="!canRun" @click="closeMenu(); query(queryText(), true)">
            {{ i18n.studio.script }}<span class="ctx-hotkey">Ctrl+Shift+Enter</span>
          </button>
          <div class="ctx-separator" role="separator" />
          <button class="ctx-item console-option" :aria-pressed="!!tab.keepGoing" @click="tab.keepGoing = !tab.keepGoing; closeMenu(true)">
            <MailIcon :name="tab.keepGoing ? 'check' : 'x'" />{{ i18n.studio.keepGoing }}
          </button>
        </template>
        <template v-else-if="menu.kind === 'more'">
          <button class="ctx-item" :disabled="!!tab.pending || !tab.sql.trim()" @click="closeMenu(true); format()">{{ i18n.second.format }}</button>
          <button class="ctx-item" @click="switchMenu('history')">{{ i18n.sql.history }}</button>
          <button class="ctx-item ctx-item--keyed" @click="switchMenu('templates')">{{ i18n.second.templates }}<MailIcon name="right" /></button>
          <div class="ctx-separator" role="separator" />
          <button class="ctx-item sql-open" @click="closeMenu(); emit('file', false, tab)">{{ i18n.studio.openFile }}</button>
          <button class="ctx-item ctx-item--keyed sql-save" @click="closeMenu(); emit('file', true, tab)">{{ i18n.studio.saveFile }}<span class="ctx-hotkey">Ctrl+S</span></button>
          <div class="ctx-separator" role="separator" />
          <button class="ctx-item" :disabled="!available" @click="closeMenu(); emit('jump', editor?.objectName() ?? '')">{{ i18n.studio.jump }}</button>
          <button class="ctx-item ctx-item--keyed" @click="switchMenu('goto')">{{ i18n.second.goLine }}<span class="ctx-hotkey">Ctrl+G</span></button>
          <button v-if="tab.errorOffset !== undefined" class="ctx-item" @click="closeMenu(); editor?.navigate(tab.errorOffset)">{{ i18n.second.goError }}</button>
          <button class="ctx-item" :disabled="!canRun" @click="closeMenu(); emit('profile', queryText())">{{ i18n.second.profile }}</button>
          <div class="ctx-separator" role="separator" />
          <button class="ctx-item" @click="closeMenu(); emit('navigator')">{{ i18n.sql.objects }}</button>
          <button class="ctx-item ctx-item--keyed" @click="switchMenu('tools')">{{ i18n.second.manage }}<MailIcon name="right" /></button>
          <button v-if="sessions" class="ctx-item" @click="switchMenu('tx')">{{ consoleLabels.transactions }}</button>
        </template>
        <template v-else-if="menu.kind === 'templates'">
          <button v-for="(sql, name) in templates" :key="name" class="ctx-item" @click="useTemplate(sql)">{{ name }}</button>
        </template>
        <form v-else-if="menu.kind === 'goto'" class="console-form" @submit.prevent="goLine">
          <label>{{ i18n.second.line }} <input v-model.number="line" type="number" min="1" class="sql-field line-no" /></label>
          <button class="btn btn-primary">{{ i18n.second.goLine }}</button>
        </form>
        <template v-else-if="menu.kind === 'tools'">
          <slot name="tools" :close="closeMenu" />
        </template>
        <template v-else-if="menu.kind === 'history'">
          <button v-if="!history.length" class="ctx-item" disabled>{{ i18n.sql.noQueries }}</button>
          <button v-for="(item, index) in history" :key="index" class="ctx-item sql-history-entry" :title="item.name"
            @click="closeMenu(); emit('history', item)">{{ item.name }}</button>
        </template>
        <template v-else-if="menu.kind === 'source'">
          <button v-for="source in sources" :key="source.id" class="ctx-item console-option" :aria-current="source.id === node.id"
            @click="closeMenu(true); source.id !== node.id && emit('source', source)">
            <SqlEngineIcon :engine="source.profile.engine" /><span class="menu-name">{{ source.name }}</span>
            <span class="ctx-hotkey">{{ sqlEngineNames[source.profile.engine] }}</span>
            <MailIcon v-if="source.id === node.id" name="check" />
          </button>
          <div class="ctx-separator" role="separator" />
          <div class="connection-note" :title="location">{{ location }}</div>
          <button class="ctx-item" @click="closeMenu(); emit('settings')">{{ i18n.sql.settings }}</button>
          <button v-if="online || connecting" class="ctx-item" @click="closeMenu(true); emit('disconnect')">{{ i18n.sql.disconnect }}</button>
          <button v-else class="ctx-item" @click="closeMenu(true); emit('connect')">{{ i18n.sql.connect }}</button>
        </template>
        <template v-else-if="menu.kind === 'schema'">
          <button class="ctx-item console-option" :aria-pressed="!activeSchema" @click="closeMenu(true); emit('namespace', '', tab)">{{ consoleLabels.allSchemas }}</button>
          <button v-for="schemaName in schemas" :key="schemaName" class="ctx-item console-option" :aria-pressed="activeSchema === schemaName"
            @click="closeMenu(true); emit('namespace', schemaName, tab)"><MailIcon name="schema" /><span class="menu-name">{{ schemaName }}</span>
            <MailIcon v-if="activeSchema === schemaName" name="check" />
          </button>
        </template>
        <template v-else>
          <label class="ctx-item console-option"><input type="checkbox" :checked="!tab.manual"
            :disabled="!!tab.transaction || !!tab.pending" @change="tab.manual = !tab.manual" /> Auto-commit</label>
          <div class="ctx-separator" role="separator" />
          <button v-for="cmd in ['BEGIN','COMMIT','ROLLBACK']" :key="cmd" class="ctx-item"
            :disabled="!available || !!tab.pending || (cmd === 'BEGIN' ? !!tab.transaction : !tab.transaction)"
            @click="closeMenu(true); emit('run',cmd,tab)">{{ cmd }}</button>
          <template v-if="tab.transaction">
            <label class="ctx-item">SAVEPOINT <input v-model="point" class="sql-field" maxlength="40" aria-label="SAVEPOINT" /></label>
            <button v-for="cmd in ['SAVEPOINT','ROLLBACK TO','RELEASE']" :key="cmd" class="ctx-item"
              :disabled="!available || !!tab.pending || !/^[a-zA-Z_]\w*$/.test(point)"
              @click="closeMenu(true); emit('run',cmd+' '+point,tab)">{{ cmd }}</button>
          </template>
        </template>
      </div>
    </Teleport>
    <SqlToolDialog v-if="editing" :title="i18n.second.parameters" @close="editing=undefined">
      <div class="sql-tool-fields">
        <template v-for="param in editing.values" :key="param.name">
          <label>:{{param.name}}<select v-model="param.kind" class="form-select"><option value="text">TEXT</option><option value="number">NUMBER</option><option value="boolean">BOOLEAN</option><option value="null">NULL</option></select></label>
          <label v-if="param.kind!=='null'">{{i18n.studio.value}}<input v-model="param.value" class="form-input query-parameter" :aria-label="param.name" @keydown.enter="applyParameters" /></label>
        </template>
      </div>
      <template #footer><button class="btn btn-primary run-parameters" @click="applyParameters">{{i18n.second.run}}</button></template>
    </SqlToolDialog>
  </div>
</template>

<style scoped src="@/styles/context-menu.css"></style>
<style scoped>
.line-no { width: 5em; }
.sql-editor-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: 1; overflow: hidden; container: sql-editor-pane / inline-size; }
.sql-console-toolbar { display: flex; align-items: center; flex: none; gap: 3px; padding: 4px 6px; min-height: 34px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-secondary); }
.sql-console-toolbar button { display: inline-flex; align-items: center; gap: 5px; height: 25px; padding: 0 5px; white-space: nowrap; flex-shrink: 0; }
.sql-tool-button { justify-content: center; min-width: 26px; }
.toolbar-spacer { flex: 1; min-width: 0; }
.toolbar-rule { height: 19px; width: 1px; background: var(--border); margin-inline: 2px; }
.run-group { display: flex; min-width: 0; border-radius: var(--radius); color: var(--green); background: color-mix(in srgb, var(--green) 12%, var(--bg-secondary)); }
.run-group button { color: inherit; }
.run-group .run-query { padding-inline: 7px; }
.run-group .run-options { padding-inline: 4px; border-inline-start: 1px solid color-mix(in srgb, currentColor 26%, transparent); }
.run-group.run-busy { color: var(--red); background: color-mix(in srgb, var(--red) 12%, var(--bg-secondary)); }
.sql-console-toolbar button[aria-expanded="true"], .sql-console-toolbar button:hover:not(:disabled) { background: var(--bg-hover); }
.source-button { flex: 0 1 auto !important; min-width: 0; max-width: 36%; }
.source-label, .namespace-button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.namespace-control { display: inline-flex; align-items: center; min-width: 0; max-width: 24%; gap: 4px; color: var(--text-secondary); }
.namespace-control .namespace-button { flex: 0 1 auto; min-width: 0; }
.connection-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--text-muted); }
.connection-dot.connected { background: var(--green); }
.in-transaction { color: var(--yellow); }
.console-menu { min-width: min(220px, calc(100vw - 8px)); max-width: min(340px, calc(100vw - 8px)); max-height: min(410px, calc(100vh - 8px)); overflow: auto; }
.console-menu :slotted(.ctx-item) { display: block; width: 100%; padding: 6px 12px; text-align: left; }
.console-menu :slotted(.ctx-item:hover:not(:disabled)) { background: var(--bg-hover); }
.console-menu :slotted(.ctx-separator) { border-top: 1px solid var(--border); margin-block: 4px; }
.console-menu .ctx-separator { margin-block: 4px; }
.console-option { display: flex; gap: 6px; align-items: center; }
.console-option[aria-pressed="true"], .console-option[aria-current="true"] { color: var(--accent); }
.menu-name { flex: 1; }
.menu-name, .connection-note, .sql-history-entry { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.connection-note { padding: 4px 12px; color: var(--text-secondary); font-size: var(--font-size-xs); }
.sql-history-entry { font-family: var(--font-mono); }
.console-form { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 8px; }
.console-form label { display: flex; align-items: center; gap: 5px; }
@container sql-editor-pane (max-width: 540px) {
  .sql-console-toolbar .tx-button, .sql-console-toolbar .format-sql, .sql-console-toolbar .settings-button { display: none; }
}
@container sql-editor-pane (max-width: 410px) {
  .sql-console-toolbar .sql-query-history, .toolbar-rule { display: none; }
  .source-button { max-width: 42%; }
}
@container sql-editor-pane (max-width: 315px) {
  .run-query span, .namespace-control > span { display: none; }
  .namespace-control { max-width: 28%; }
}
</style>
