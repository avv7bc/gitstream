<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";

const props = defineProps<{ count: Readonly<{ total: number; unread: number }> }>();
const { i18n } = useI18n();
const hint = computed(() => i18n.value.mail.messageCount
  .replace("{total}", String(props.count.total))
  .replace("{unread}", String(props.count.unread)));
</script>

<template>
  <span v-if="count.total > 0" class="mail-count" :title="hint">
    <span><strong v-if="count.unread">{{ count.unread }}/</strong>{{ count.total }}</span>
  </span>
</template>

<style scoped>
.mail-count {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.mail-count strong { font-weight: 700; }
</style>
