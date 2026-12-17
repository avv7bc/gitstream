<script setup lang="ts">
import { CheckCheck, Mail } from "@lucide/vue";
import { mailLabels as t, type MailState } from "@/composables/useMail";
defineProps<{ state: MailState }>();
</script>
<template>
  <div class="mail-status">
    <Mail :size="14" /><span>{{ state.address }}</span> · {{ t.unseen }} ({{ state.unread }})
    <div v-if="state.error">{{ state.data ? t.cached : state.error }}</div>
    <div v-else-if="state.loading || state.updating">{{ t.loading }}</div>
    <div v-else-if="state.lastSync">
      <CheckCheck :size="14" /> {{ new Date(state.lastSync).toLocaleTimeString() }}
    </div>
  </div>
</template>
<style scoped>
.mail-status {
  display: flex;
  align-items: center;
  gap: 7px;
  background: var(--statusbar-bg);
  color: var(--statusbar-fg);
  font-size: var(--font-size-xs);
  padding: 0 10px;
  height: var(--statusbar-height);
  flex: none;
  white-space: nowrap;
}
.mail-status div {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 7px;
}
span {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
