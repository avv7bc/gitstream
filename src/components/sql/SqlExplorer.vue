<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useMenuPosition } from "@/composables/useMenuPosition";
import { useI18n } from "@/composables/useI18n";
import type { SqlObject } from "@/composables/useSqlSources";
import type { SqlProfile } from "@/utils/sourceTree";
import { isRelation, kinds, label, objectKey, type ObjectKind, type TableMenuAction } from "@/utils/sqlStudio";
import MailIcon from "@/components/mail/MailIcon.vue";

const props = defineProps<{
  profile: SqlProfile; objects: SqlObject[]; selected: SqlObject | null; available: boolean;
  term: string; loading: boolean; more: boolean;
}>();
const emit = defineEmits<{
  search: [term:string]; pick: [object: SqlObject]; preview: [object: SqlObject]; refresh: [more: boolean];
  create: [schema?: string]; edit: [object: SqlObject];
  tableAction: [action: TableMenuAction, table: SqlObject];
}>();
const { i18n } = useI18n();
const filter = ref(props.term);
watch(() => props.term,term => { filter.value = term; });
const groups = computed(() => {
  const match = props.term ? "" : filter.value.trim().toLocaleLowerCase();
  const result = new Map<string, { schema?: SqlObject; count: number; items: Map<ObjectKind, SqlObject[]> }>();
  for (const o of props.objects) {
    if (match && !(o.schema + "." + label(o) + " " + o.kind).toLocaleLowerCase().includes(match)) continue;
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
    <form class="search" @submit.prevent="emit('search',filter)">
      <input v-model="filter" type="search" class="sql-field" :placeholder="i18n.sql.searchObjects" :aria-label="i18n.sql.searchObjects"
        @input="!($event.target as HTMLInputElement).value && term && emit('search','')" />
      <button class="toolbar-btn" :disabled="!available" :title="i18n.studio.server" :aria-label="i18n.studio.server">⌕</button>
      <button v-if="term" type="button" class="toolbar-btn" @click="emit('search','')">×</button>
    </form>
    <div class="sections sql-object-list">
      <details v-for="[schema, group] in groups" :key="schema" class="section" open>
        <summary class="section-header" @contextmenu.prevent="group.schema && profile.engine === 'postgres' && !profile.readOnly && available && emit('edit',group.schema)">
          <MailIcon name="right" class="chevron" :size="12" />
          <span class="sql-object-name" :title="schema">{{ schema }}</span>
          <span class="section-count">{{ group.count }}</span>
          <button v-if="group.schema && profile.engine === 'postgres'" class="toolbar-btn" :disabled="!available"
            :title="i18n.studio.section.properties" :aria-label="i18n.studio.section.properties" @click.prevent.stop="emit('pick',group.schema)">
            <MailIcon name="settings" :size="13" />
          </button>
          <button v-if="!profile.readOnly" class="toolbar-btn" :disabled="!available" :title="i18n.studio.create"
            :aria-label="i18n.studio.create + ' · ' + schema" @click.prevent.stop="emit('create',schema)"><MailIcon name="plus" :size="13" /></button>
        </summary>
        <div class="section-items">
          <template v-for="kind in kinds" :key="kind">
            <details v-if="group.items.has(kind)" :open="!!filter || kind === 'table' || kind === 'view' || group.items.size === 1" class="kind">
              <summary><MailIcon name="right" class="chevron" :size="11" />{{ i18n.studio.kind[kind] }}
                <span class="section-count">{{ group.items.get(kind)?.length }}</span>
              </summary>
              <button v-for="o in group.items.get(kind)" :key="objectKey(o)" class="sidebar-item" :data-kind="kind"
                :aria-haspopup="kind === 'table' ? 'menu' : undefined"
                :class="{ selected: selectedKey === objectKey(o) }" :aria-pressed="selectedKey === objectKey(o)"
                :title="label(o) + ' · ' + i18n.studio.kind[kind]" :disabled="!available" @click="emit('pick',o)"
                @dblclick="emit('preview',o)" @contextmenu.prevent.stop="contextMenu($event, o)">
                <MailIcon :name="isRelation(o) ? 'list' : 'drafts'" :size="13" /><span class="sql-object-name">{{ label(o) }}</span>
              </button>
            </details>
          </template>
        </div>
      </details>
    </div>
    <button v-if="more" class="toolbar-btn sql-load-more" :disabled="!available" @click="emit('refresh',true)">{{ i18n.sql.loadMore }}</button>
    <div v-if="objects.length" class="object-actions">
      <button class="toolbar-btn sql-preview" :disabled="!available || !selected || !isRelation(selected)"
        @click="selected && emit('preview',selected)">{{ i18n.sql.preview }}</button>
      <button class="toolbar-btn studio-edit" :disabled="!available || !selected || (profile.readOnly && !isRelation(selected))"
        @click="selected && emit('edit',selected)">
        <MailIcon name="settings" :size="13" />{{ i18n.studio.actions }}
      </button>
    </div>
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
.search { display:flex; gap:4px; }
.search input { flex:1; min-width:0; }
.sql-objects { display: flex; flex-direction: column; flex: 1; height: 100%; min-height: 0; min-width: 0; overflow: hidden; color: var(--text-primary); font-size: var(--font-size-sm); }
.sql-object-name, .panel-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: none; }
.sql-field { min-width: 0; height: var(--gr-btn-h-sm, 23px); padding: 0 7px; font-size: var(--font-size-xs); margin: 6px 8px; flex-shrink: 0; }
.section-header button { padding: 4px; }
.sql-object-list { min-height: 0; overflow: auto; flex: 1; }
details[open] > summary .chevron { transform: rotate(90deg); }
summary { display: flex; align-items: center; gap: 5px; list-style: none; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
.kind > summary { padding: 4px 5px 4px 14px; font-size: var(--font-size-xs); color: var(--text-secondary); }
.kind > summary:hover { background: var(--bg-hover); }
.kind .sidebar-item { width: 100%; padding-inline-start: 30px; text-align: left; }
.selected .mi { color: var(--accent); }
.object-actions { display: flex; flex-wrap: wrap; border-top: 1px solid var(--border-subtle); padding: 3px; }
.object-actions button, .sql-load-more { justify-content: center; flex: 1 0 auto; padding: 4px 6px; font-size: var(--font-size-xs); }
.sql-load-more { flex-grow: 0; }
button:disabled { opacity: .45; cursor: not-allowed; }
:is(button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
