<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";
import type { SqlEngine } from "@/utils/sourceTree";
import type { SqlObject, SqlRows } from "@/composables/useSqlSources";
import { joins } from "@/utils/sqlRelations";

const props = defineProps<{ engine: SqlEngine; result: SqlRows; objects: SqlObject[] }>();
const emit = defineEmits<{ pick: [object: SqlObject]; open: [sql: string] }>();
const { i18n } = useI18n();
const links = computed(() => joins(props.engine,props.result.rows));
function resolve(endpoint: SqlObject) {
  return props.objects.find(o => o.schema === endpoint.schema && o.name === endpoint.name && o.kind === endpoint.kind);
}
function pick(endpoint: SqlObject) {
  const match = resolve(endpoint);
  if (match) emit("pick", match);
}
</script>

<template>
  <div class="relations">
    <div v-for="(link, index) in links" :key="index" class="link">
      <template v-for="(endpoint, side) in [link.child,link.parent]" :key="side">
        <span v-if="side" class="edge">N ──→ 1</span>
        <div class="entity">
          <button :disabled="!resolve(endpoint)" @click="pick(endpoint)">{{ endpoint.schema }}.{{ endpoint.name }}</button>
          <div v-for="(pair, i) in link.pairs" :key="i">{{ pair[side] }}</div>
        </div>
      </template>
      <button class="btn btn-secondary" :disabled="result.truncated" :title="i18n.studio.openSql" @click="emit('open',link.sql)">JOIN</button>
    </div>
    <footer>{{ i18n.studio.section.relations }} · {{ links.length }}</footer>
  </div>
</template>

<style scoped>
.relations { padding: 10px; overflow: auto; }
.link { display: grid; grid-template-columns: minmax(110px,1fr) max-content minmax(110px,1fr) auto; align-items: center; gap: 8px; margin-bottom: 12px; }
.entity { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; overflow-wrap: anywhere; }
.entity div, .entity button { text-align: left; padding: 4px 8px; width: 100%; }
.entity div { font-family: var(--font-mono); border-top: 1px solid var(--border-subtle); }
.entity button { background: var(--bg-tertiary); font-weight: 600; }
.entity button:enabled:hover, .edge { color: var(--accent); }
footer { color: var(--text-secondary); }
</style>
