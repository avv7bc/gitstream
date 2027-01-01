<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "@/composables/useI18n";
import type { ToastItem } from "@/composables/useToast";

const props = defineProps<{ progress: NonNullable<ToastItem["progress"]> }>();
const { locale } = useI18n();
const formats = computed(() => ["byte", "kilobyte", "megabyte", "gigabyte"].map((unit, index) => {
  const digits = index >= 2 ? 1 : 0;
  const options = { style: "unit", minimumFractionDigits: digits, maximumFractionDigits: digits } as const;
  return {
    size: new Intl.NumberFormat(locale.value, { ...options, unit }),
    speed: new Intl.NumberFormat(locale.value, { ...options, unit: unit + "-per-second" }),
  };
}));

function format(bytes: number, kind: "size" | "speed" = "size") {
  let unit = 0;
  while (bytes >= 1024 && unit < formats.value.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return formats.value[unit][kind].format(bytes);
}

const displayed = ref(props.progress.transfer?.done ?? 0);
const displayedPercent = computed(() => {
  const { transfer, percent } = props.progress;
  if (!transfer?.total || displayed.value === transfer.done) return percent;
  return Math.min(99, displayed.value * 100 / transfer.total);
});
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let frame = 0;

// События приходят раз в 200 мс. Сглаживаем только показания, скорость считаем по реальным байтам.
watch(() => props.progress.transfer?.done ?? 0, target => {
  cancelAnimationFrame(frame);
  if (target <= displayed.value || reducedMotion.matches) {
    displayed.value = target;
    return;
  }
  const from = displayed.value;
  const start = performance.now();
  function step(now: number) {
    const fraction = Math.max(0, Math.min(1, (now - start) / 180));
    displayed.value = from + (target - from) * fraction;
    if (fraction < 1) frame = requestAnimationFrame(step);
  }
  frame = requestAnimationFrame(step);
});
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <div class="toast-progress">
    <progress :value="displayedPercent ?? undefined" max="100" :aria-label="progress.label" />
    <div class="toast-progress-details">
      <strong v-if="displayedPercent !== null">{{ Math.round(displayedPercent) }}%</strong>
      <span v-else>{{ progress.label }}</span>
      <span v-if="progress.transfer" class="toast-progress-size">
        {{ format(displayed) }}<template v-if="progress.transfer.total"> / {{ format(progress.transfer.total) }}</template>
      </span>
      <span v-if="progress.transfer?.bytesPerSecond != null" class="toast-progress-speed">
        {{ format(progress.transfer.bytesPerSecond, "speed") }}
      </span>
    </div>
  </div>
</template>
