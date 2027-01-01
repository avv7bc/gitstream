<script setup lang="ts">
import postgresql from "@/assets/database/postgresql.svg";
import clickhouse from "@/assets/database/clickhouse.svg";
import sqlite from "@/assets/database/sqlite.svg";
import type { SqlEngine } from "@/utils/sourceTree";

defineProps<{ engine: SqlEngine }>();
const icons = { postgres: postgresql, clickhouse, sqlite };
</script>

<template>
  <img class="sql-engine-icon" :src="icons[engine]" alt="" draggable="false" />
</template>

<style scoped>
.sql-engine-icon { display: block; flex: none; width: 16px; height: 16px; object-fit: contain; border-radius: 2px; }
</style>
