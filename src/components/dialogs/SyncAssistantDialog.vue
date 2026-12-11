<script setup lang="ts">
import { computed } from "vue";
import { useSync } from "@/composables/useSync";
import NoticeDialog from "./NoticeDialog.vue";
import { useI18n } from "@/composables/useI18n";
import type { PullMode, PullTarget } from "@/composables/usePull";
import type { Remedy } from "@/types";

const emit = defineEmits<{ changed: []; pull: [mode: PullMode, target: Pick<PullTarget, "branch" | "reference">] }>();

const { situation, busy, applyRemedy, dismiss } = useSync();
const { i18n } = useI18n();

const sync = computed(() => i18n.value.sync);

const title = computed(() => {
  const s = situation.value;
  if (!s) return "";
  const t = sync.value.situations[s.id];
  return t ? t.title : s.id;
});

const detail = computed(() => {
  const s = situation.value;
  if (!s) return "";
  const t = sync.value.situations[s.id];
  if (!t) return "";
  // Подставляем число коммитов remote (behind) в шаблон вида "...{n}...".
  return t.detail.replace("{ahead}", String(s.ahead)).replace("{behind}", String(s.behind));
});

function remedyText(r: Remedy) {
  return sync.value.remedies[r.id] || { label: r.id, detail: "" };
}

async function onRemedy(r: Remedy) {
  if (r.id === "pull_rebase" || r.id === "pull_merge") {
    const active = situation.value;
    if (active) emit("pull", r.id === "pull_rebase" ? "rebase" : "merge", { branch: active.branch, reference: active.target_ref });
    return;
  }
  await applyRemedy(r.id);
  emit("changed");
}
</script>

<template>
  <NoticeDialog v-if="situation" :title="title" :busy="busy" @close="dismiss">
    <p>{{ detail }}</p>
    <template #actions>
      <button
        v-for="r in situation.remedies"
        :key="r.id"
        class="btn"
        :class="r.danger === 'danger' ? 'btn-danger' : r.recommended ? 'btn-primary' : 'btn-secondary'"
        :disabled="busy"
        :title="remedyText(r).detail"
        @click="onRemedy(r)"
      >{{ remedyText(r).label }}</button>
      <button class="btn btn-secondary" :disabled="busy" @click="dismiss">{{ i18n.sync.dismiss }}</button>
    </template>
  </NoticeDialog>
</template>
