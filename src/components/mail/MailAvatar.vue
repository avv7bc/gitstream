<script setup lang="ts">
import { computed } from "vue";
import type { MailPerson } from "@/types/mail";

const props = withDefaults(defineProps<{ person: MailPerson; size?: number }>(), { size: 32 });
const initials = computed(() => {
  const parts = (props.person.name || props.person.email.split("@")[0]).split(/[\s._-]+/).filter((p) => /[\p{L}\p{N}]/u.test(p));
  const first = (s?: string) => (s ? [...s.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "" : "");
  return (first(parts[0]) + first(parts[1])).toUpperCase() || "?";
});
// Цвет зависит только от адреса: один человек выглядит одинаково везде.
const lane = computed(() => {
  let h = 0;
  for (const c of props.person.email.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 6) + 1;
});
</script>

<template>
  <span class="mail-av" :style="{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.36)}px`, '--c': `var(--lane-${lane})` }" aria-hidden="true">{{ initials }}</span>
</template>
