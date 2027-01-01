<script setup lang="ts">
import { ref } from "vue";
import type { SqlTab } from "@/composables/useSqlWorkspace";
import type { SqlEngine } from "@/utils/sourceTree";
import { useI18n } from "@/composables/useI18n";
import SqlEditor from "./SqlEditor.vue";

const props = defineProps<{
  tab: SqlTab;
  available: boolean;
  schema: Record<string, string[]>;
  engine: SqlEngine;
}>();
const emit = defineEmits<{ run: [sql: string, tab: SqlTab]; cancel: [tab: SqlTab]; save: [name: string, tab: SqlTab]; explain: [query: string] }>();
const { i18n } = useI18n();
const editor = ref<InstanceType<typeof SqlEditor>>();
const saving = ref(false);
const name = ref("");
function save() {
  if (!name.value.trim() || !props.tab.sql.trim()) return;
  emit("save", name.value.trim(), props.tab);
  saving.value = false;
}
</script>

<template>
  <div class="sql-editor-pane">
    <div class="sql-strip">
      <button v-if="tab.pending" class="btn btn-secondary" @click="emit('cancel', tab)">{{ i18n.sql.cancel }}</button>
      <button v-else class="btn btn-primary" :disabled="!available || !tab.sql.trim()" title="Ctrl / ⌘ + Enter" @click="editor?.run()">▶ {{ i18n.sql.run }}</button>
      <button class="toolbar-btn" :disabled="!available || !tab.sql.trim()"
        @click="emit('explain', editor?.selectedQuery().trim() || tab.sql)">{{ i18n.studio.explain }}</button>
      <slot />
      <button class="toolbar-btn" :disabled="!tab.sql.trim()" @click="name = tab.name; saving = true">{{ i18n.sql.saveQuery }}</button>
    </div>
    <form v-if="saving" class="sql-strip sql-name-form" @submit.prevent="save" @keydown.esc="saving = false">
      <input v-model="name" class="sql-field" :placeholder="i18n.sql.queryName" :aria-label="i18n.sql.queryName" required />
      <button type="submit" class="btn btn-primary">{{ i18n.mail.save }}</button>
      <button type="button" class="btn btn-secondary" @click="saving = false">{{ i18n.dialog.confirm.cancel }}</button>
    </form>
    <SqlEditor ref="editor" v-model="tab.sql" :engine="engine" :title="i18n.sql.editor" :schema="schema" @run="emit('run', $event, tab)" />
  </div>
</template>

<style scoped>
.sql-editor-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: 1; overflow: auto; }
.sql-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 4px 8px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-secondary); }
.sql-name-form input { flex: 1 1 10em; min-width: 0; }
</style>
