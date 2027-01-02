<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, executeSql, type SqlObject } from "@/composables/useSqlSources";
import { matchesSqlObject } from "@/composables/sqlCatalog";
import { useSqlLog } from "@/composables/useSqlLog";
import type { SqlProfile } from "@/utils/sourceTree";
import { isRelation, kinds, label, objectKey, type ObjectKind, type TableMenuAction } from "@/utils/sqlStudio";
import MailIcon from "@/components/mail/MailIcon.vue";

const props = defineProps<{
  profile: SqlProfile; objects: SqlObject[]; selected: SqlObject | null; available: boolean;
  filter: string; searched: boolean; schema?: string; loading: boolean; more: boolean;
}>();
const emit = defineEmits<{
  pick: [object: SqlObject]; preview: [object: SqlObject]; refresh: [more: boolean];
  create: [schema?: string]; connect: []; edit: [object: SqlObject];
  tableAction: [action: TableMenuAction, table: SqlObject];
}>();
const { i18n } = useI18n();
const log = useSqlLog(props.profile.id);
const kindIcons = {
  table: "grid", view: "eye", materialized: "eye", foreign: "grid", function: "function",
  procedure: "terminal", sequence: "hash", type: "type", index: "search", trigger: "bolt", dictionary: "drafts",
} as const;
const expandedColumns = ref(new Set<string>());
const fields = ref(new Map<string, { name: string; type: string }[]>());
const pendingColumns = new Map<string, string>();

function resetColumns() {
  for (const id of pendingColumns.values()) void cancelSql(id).catch(() => undefined);
  pendingColumns.clear();
  expandedColumns.value.clear();
  fields.value.clear();
}

watch(() => [props.objects, props.available], resetColumns);
onUnmounted(resetColumns);

async function toggleColumns(object: SqlObject) {
  const key = objectKey(object);
  if (expandedColumns.value.delete(key)) return;
  expandedColumns.value.add(key);
  if (fields.value.has(key) || pendingColumns.has(key)) return;
  const id = crypto.randomUUID();
  pendingColumns.set(key, id);
  try {
    const rows = await executeSql(props.profile, { kind: "columns", schema: object.schema, table: object.name }, id);
    if (pendingColumns.get(key) !== id) return;
    fields.value.set(key, rows.rows.map(([name, type]) => ({ name: name ?? "", type: type ?? "" })));
    if (rows.truncated) log.notify({ kind: "warning", title: i18n.value.sql.limited });
  } catch (error) {
    if (pendingColumns.get(key) !== id) return;
    expandedColumns.value.delete(key);
    log.notify({ kind: "error", title: i18n.value.sql.error, text: String(error) });
  } finally {
    if (pendingColumns.get(key) === id) pendingColumns.delete(key);
  }
}
const groups = computed(() => {
  const match = props.searched ? "" : props.filter.trim().toLocaleLowerCase();
  const result = new Map<string, { schema?: SqlObject; count: number; items: Map<ObjectKind, SqlObject[]> }>();
  for (const o of props.objects) {
    if (props.schema && o.schema !== props.schema) continue;
    if (match && !matchesSqlObject(o, match)) continue;
    if (!result.has(o.schema)) result.set(o.schema, { count: 0, items: new Map() });
    const group = result.get(o.schema)!;
    if (o.kind === "schema") group.schema = o;
    else {
      const kind = o.kind as ObjectKind;
      if (!group.items.has(kind)) group.items.set(kind, []);
      group.items.get(kind)!.push(o);
      group.count++;
    }
  }
  return result;
});
const menu = ref<{ x: number; y: number; table: SqlObject; trigger: HTMLElement } | null>(null);
const menuElement = useMenuPosition(menu);
const selectedKey = computed(() => {
  const target = menu.value?.table ?? props.selected;
  return target && objectKey(target);
});
watch(() => [props.objects, props.available], () => { menu.value = null; });

function contextMenu(event: MouseEvent, object: SqlObject) {
  if (!props.available) return;
  if (object.kind !== "table") {
    if (!props.profile.readOnly) emit("edit", object);
    return;
  }
  const trigger = event.currentTarget as HTMLElement;
  const rect = trigger.getBoundingClientRect();
  menu.value = { table: object, trigger, x: event.clientX || rect.left, y: event.clientY || rect.bottom };
  nextTick(() => menuElement.value?.querySelector("button")?.focus());
}

function choose(action: TableMenuAction) {
  const target = menu.value;
  menu.value = null;
  if (!target || !props.available || (action !== "open" && props.profile.readOnly)) return;
  emit("tableAction", action, target.table);
}

function menuKey(event: KeyboardEvent) {
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    menu.value?.trigger.focus();
    menu.value = null;
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const items = Array.from(menuElement.value!.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  }
}
</script>

<template>
  <aside class="sql-objects sidebar-tree" :aria-label="i18n.sql.objects">
    <div class="schema-tools">
      <button v-if="!profile.readOnly" class="toolbar-btn studio-create" :disabled="!available"
        v-tooltip="i18n.studio.create" :aria-label="i18n.studio.create" @click="emit('create', schema)"><MailIcon name="plus" /></button>
      <button v-if="available || loading" class="toolbar-btn sql-refresh" :disabled="loading"
        v-tooltip="i18n.sql.refresh" :aria-label="i18n.sql.refresh" @click="emit('refresh', false)"><MailIcon name="fetch" /></button>
      <button v-else class="toolbar-btn sql-connect-tree" @click="emit('connect')">{{ i18n.sql.connect }}</button>
    </div>
    <div class="sections sql-object-list">
      <details v-for="([schema, group], i) in groups" :key="schema" class="section" :open="!!filter || !!props.schema || i === 0">
        <summary class="section-header" @contextmenu.prevent="group.schema && profile.engine === 'postgres' && !profile.readOnly && available && emit('edit',group.schema)">
          <MailIcon name="right" class="chevron" :size="12" />
          <MailIcon name="schema" class="schema-icon" :size="14" />
          <span class="sql-object-name" :title="schema">{{ schema }}</span>
          <span class="section-count">{{ group.count }}</span>
          <button v-if="group.schema && profile.engine === 'postgres'" class="toolbar-btn" :disabled="!available"
            v-tooltip="i18n.studio.section.properties" :aria-label="i18n.studio.section.properties" @click.prevent.stop="emit('pick',group.schema)">
            <MailIcon name="settings" :size="13" />
          </button>
          <button v-if="!profile.readOnly" class="toolbar-btn" :disabled="!available" v-tooltip="i18n.studio.create"
            :aria-label="i18n.studio.create + ' · ' + schema" @click.prevent.stop="emit('create',schema)"><MailIcon name="plus" :size="13" /></button>
        </summary>
        <div class="section-items">
          <template v-for="kind in kinds" :key="kind">
            <details v-if="group.items.has(kind)" :open="!!filter || kind === 'table' || kind === 'view' || group.items.size === 1" class="kind" :data-kind="kind">
              <summary><MailIcon name="right" class="chevron" :size="11" /><MailIcon :name="kindIcons[kind]" :size="13" />{{ i18n.studio.kind[kind] }}
                <span class="section-count">{{ group.items.get(kind)?.length }}</span>
              </summary>
              <template v-for="o in group.items.get(kind)" :key="objectKey(o)">
                <div class="object-row" :class="{ selected: selectedKey === objectKey(o) }" :data-kind="kind">
                  <button v-if="isRelation(o)" class="column-disclosure" :aria-label="i18n.sqlConsole.treeColumns + ' · ' + label(o)"
                    :aria-expanded="expandedColumns.has(objectKey(o))" :disabled="!available" @click="toggleColumns(o)">
                    <MailIcon name="right" :size="11" />
                  </button>
                  <button class="sidebar-item" :aria-haspopup="kind === 'table' ? 'menu' : undefined"
                    :aria-pressed="selectedKey === objectKey(o)" :title="label(o) + ' · ' + i18n.studio.kind[kind]"
                    :disabled="!available" @click="$event.detail <= 1 && emit('pick',o)"
                    @dblclick="emit('preview',o)" @keydown.enter.prevent="isRelation(o) ? emit('preview', o) : emit('pick', o)"
                    @contextmenu.prevent.stop="contextMenu($event, o)">
                    <MailIcon :name="kindIcons[kind]" :size="13" /><span class="sql-object-name">{{ label(o) }}</span>
                  </button>
                  <button v-if="kind === 'table'" class="object-menu-button" v-tooltip="i18n.studio.actions" :aria-label="i18n.studio.actions + ' · ' + label(o)"
                    :disabled="!available" @click="contextMenu($event, o)"><MailIcon name="more" /></button>
                </div>
                <div v-if="expandedColumns.has(objectKey(o))" class="column-list">
                  <div v-for="(field, index) in fields.get(objectKey(o))" :key="index" class="column-row">
                    <MailIcon name="column" :size="12" /><span class="sql-object-name" :title="field.name">{{ field.name }}</span>
                    <span class="field-type" :title="field.type">{{ field.type }}</span>
                  </div>
                </div>
              </template>
            </details>
          </template>
        </div>
      </details>
    </div>
    <button v-if="more" class="toolbar-btn sql-load-more" :disabled="!available" @click="emit('refresh',true)">{{ i18n.sql.loadMore }}</button>
  </aside>
  <Teleport to="body">
    <template v-if="menu">
      <div class="ctx-backdrop" @pointerdown="menu = null" @contextmenu.prevent="menu = null" />
      <div ref="menuElement" class="ctx-menu table-menu" role="menu" :aria-label="menu.table.name"
        :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @keydown.stop="menuKey" @contextmenu.prevent>
        <button class="ctx-item" role="menuitem" @click="choose('open')">
          <MailIcon name="list" />{{ i18n.studio.tableMenu.open }}
        </button>
        <button class="ctx-item" role="menuitem" :disabled="profile.readOnly" @click="choose('edit')">
          <MailIcon name="pen" />{{ i18n.studio.tableMenu.edit }}
        </button>
        <div class="ctx-separator" role="separator" />
        <button class="ctx-item ctx-danger" role="menuitem" :disabled="profile.readOnly" @click="choose('drop')">
          <MailIcon name="trash" />{{ i18n.studio.tableMenu.drop }}
        </button>
      </div>
    </template>
  </Teleport>
</template>

<style scoped src="@/styles/context-menu.css"></style>
<style scoped>
.table-menu .ctx-item { display: flex; align-items: center; gap: 8px; }
.table-menu .ctx-separator { margin-block: 4px; }
.schema-tools { display: flex; justify-content: flex-end; gap: 2px; padding-inline: 5px; }
.schema-tools button { min-height: 23px; padding: 3px 4px; }
.sql-objects { display: flex; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; container-type: inline-size; color: var(--text-primary); font-size: var(--font-size-sm); }
.sql-object-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: none; }
.section-header button { padding: 4px; }
.sql-object-list { min-height: 0; }
details[open] > summary .chevron { transform: rotate(90deg); }
summary { display: flex; align-items: center; gap: 5px; list-style: none; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
.kind > summary { padding: 4px 5px 4px 14px; font-size: var(--font-size-xs); color: var(--text-secondary); }
.kind > summary:hover { background: var(--bg-hover); }
.section-header { min-height: 24px; padding: 0 4px; }
.schema-icon, .section-header .sql-object-name { color: var(--purple); }
.kind { --object-tone: var(--accent); }
.kind[data-kind="table"] { --object-tone: var(--blue); }
.kind:is([data-kind="view"], [data-kind="materialized"], [data-kind="foreign"]) { --object-tone: var(--teal, var(--accent)); }
.kind:is([data-kind="function"], [data-kind="procedure"]) { --object-tone: var(--yellow); }
.kind:is([data-kind="index"], [data-kind="trigger"]) { --object-tone: var(--orange); }
.kind[data-kind="sequence"] { --object-tone: var(--green); }
.kind[data-kind="type"] { --object-tone: var(--purple); }
.kind summary, .object-row .sidebar-item { color: var(--object-tone); }
.object-row { display: flex; align-items: center; padding-inline: 26px 4px; gap: 3px; }
.object-row.selected { background: var(--bg-active); }
.object-row.selected .sql-object-name { color: var(--text-primary); }
.object-row:hover { background: var(--bg-hover); }
.kind .sidebar-item { display: flex; align-items: center; gap: 5px; flex: 1; min-width: 0; min-height: 23px; padding: 0; text-align: left; }
.column-disclosure, .object-menu-button { display: grid; flex: none; place-items: center; width: 15px; color: var(--text-secondary); }
.column-disclosure[aria-expanded="true"] .mi { transform: rotate(90deg); }
.object-menu-button { opacity: 0; }
.object-row:hover .object-menu-button, .object-row:focus-within .object-menu-button, .object-row.selected .object-menu-button { opacity: 1; }
.column-row { display: flex; align-items: center; gap: 4px; padding: 3px 3px 3px 44px; font-size: var(--font-size-xs); color: var(--text-secondary); }
.column-row .mi { color: var(--blue); }
.field-type { margin-inline-start: auto; max-width: 35%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono); }
.sql-load-more { justify-content: center; padding: 4px 6px; font-size: var(--font-size-xs); }
.sql-load-more { flex-grow: 0; }
button:disabled { opacity: .45; cursor: not-allowed; }
:is(button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

@container (width < 128px) {
  .sql-objects .section > summary.section-header { gap: 3px; }
  .sql-objects .section > .section-header > :is(.schema-icon, .section-count) { display: none; }
  .object-row { padding-inline-start: 14px; }
  .sql-objects .object-row > button.sidebar-item { padding-inline: 0; }
}
</style>
