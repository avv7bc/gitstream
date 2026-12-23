<script setup lang="ts">
import { computed } from "vue";
import type { MailGitRef } from "@/types/mail";
const props = defineProps<{ git: MailGitRef }>();
const view = computed(() => {
  const g = props.git;
  if (g.pr) return { text: `PR #${g.pr}`, kind: "pr" };
  if (g.issue) return { text: `Issue #${g.issue}`, kind: "pr" };
  if (g.tag) return { text: g.tag, kind: "tag" };
  if (g.sha) return { text: g.sha.slice(0, 7), kind: "sha" };
  return { text: g.slug.split("/").pop() ?? g.slug, kind: "sha" };
});
</script>

<template><span class="mail-chip" :class="view.kind" :title="git.slug">{{ view.text }}</span></template>
