<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import type { ToastItem, ToastKind } from "@/composables/useToast";

const props = withDefaults(defineProps<{
  title: string;
  kind?: ToastKind;
  icon?: "download";
  progress?: ToastItem["progress"];
  busy?: boolean;
  /** Автоскрытие через N мс (0 — без автоскрытия). Наведение мыши ставит таймер на паузу. */
  timeout?: number;
  closeLabel?: string;
}>(), { kind: "info", timeout: 0 });
const emit = defineEmits<{ close: [] }>();
const { i18n } = useI18n();

let timer: ReturnType<typeof setTimeout> | null = null;
let hovered = false;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function startTimer() {
  stopTimer();
  if (!props.timeout || hovered) return;
  timer = setTimeout(() => {
    timer = null;
    if (props.busy) startTimer();
    else emit("close");
  }, props.timeout);
}

function onEnter() {
  hovered = true;
  stopTimer();
}

function onLeave() {
  hovered = false;
  startTimer();
}

function close() {
  if (!props.busy) emit("close");
}

watch(() => props.timeout, startTimer);
onMounted(startTimer);
onBeforeUnmount(stopTimer);
</script>

<template>
  <div
    class="toast"
    :class="`toast-${kind}`"
    :role="kind === 'error' || kind === 'warning' ? 'alert' : 'status'"
    @mouseenter="onEnter"
    @mouseleave="onLeave"
  >
    <div class="toast-avatar" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <template v-if="icon === 'download'"><path d="M12 4v11" /><path d="M7 11l5 5 5-5" /><path d="M5 20h14" /></template>
        <path v-else-if="kind === 'success'" d="M5 12.5l4.5 4.5L19 7.5" />
        <template v-else-if="kind === 'error'"><path d="M7 7l10 10" /><path d="M17 7L7 17" /></template>
        <template v-else-if="kind === 'warning'"><path d="M12 5.5v8" /><path d="M12 18.5h.01" /></template>
        <template v-else><path d="M12 10.5v7" /><path d="M12 6.5h.01" /></template>
      </svg>
    </div>
    <div class="toast-main">
      <div class="toast-head">
        <span class="toast-title">{{ title }}</span>
        <button
          class="toast-close"
          :disabled="busy"
          :aria-label="closeLabel || i18n.toast.close"
          :title="closeLabel || i18n.toast.close"
          @click="close"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>
        </button>
      </div>
      <div v-if="$slots.default" class="toast-text"><slot /></div>
      <div v-if="progress" class="toast-progress">
        <span>{{ progress.label }}</span>
        <progress :value="progress.percent ?? undefined" max="100" :aria-label="progress.label" />
        <strong v-if="progress.percent !== null">{{ progress.percent }}%</strong>
      </div>
      <div v-else-if="$slots.actions" class="toast-actions"><slot name="actions" /></div>
    </div>
  </div>
</template>
