<script setup lang="ts">
import { computed } from "vue";
import { useSync } from "@/composables/useSync";
import ToastCard from "./ToastCard.vue";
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
  <ToastCard v-if="situation" :title="title" kind="warning" :busy="busy" :close-label="i18n.sync.dismiss" @close="dismiss">
    <p v-if="detail">{{ detail }}</p>
    <template #actions>
      <button
        v-for="r in situation.remedies"
        :key="r.id"
        class="toast-btn"
        :class="{ danger: r.danger === 'danger', muted: !r.recommended && r.danger !== 'danger', recommended: r.recommended }"
        :disabled="busy"
        :title="remedyText(r).detail"
        @click="onRemedy(r)"
      >
        <span class="toast-btn-label">{{ remedyText(r).label }}</span>
        <!-- Пояснение к решению: по умолчанию скрыто (оно в title), скины могут показать. -->
        <small v-if="remedyText(r).detail" class="toast-btn-detail">{{ remedyText(r).detail }}</small>
      </button>
    </template>
  </ToastCard>
</template>
