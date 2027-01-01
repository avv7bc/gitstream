<script setup lang="ts">
import { ref } from "vue";
import { usePanelResize } from "./usePanelResize";

const sizes = usePanelResize("gitstream-layout-staging", {
  sources: { initial: 210, min: 132, axis: "x" },
  staging: { initial: 360, min: 260, axis: "x", invert: true },
  repos: { initial: 160, min: 70, axis: "y" },
  graph: { initial: null, min: 96, axis: "y" },
  details: { initial: 170, min: 60, axis: "y" },
});
const repos = ref<HTMLElement | null>(null);
const graph = ref<HTMLElement | null>(null);
const details = ref<HTMLElement | null>(null);
</script>

<template>
  <div class="staging-layout">
    <aside class="staging-sources" :style="{ width: sizes.px('sources') }">
      <div ref="repos" class="staging-slot" :style="sizes.flexBox('repos')"><slot name="repos" /></div>
      <div class="resize-handle-h" @mousedown="sizes.start($event, 'repos', repos)" />
      <div class="staging-slot"><slot name="branches" /></div>
      <slot name="update" />
    </aside>
    <div class="resize-handle-v" @mousedown="sizes.start($event, 'sources')" />

    <main v-if="$slots.workspace" class="staging-slot"><slot name="workspace" /></main>
    <template v-else>
      <main class="staging-center">
        <div ref="graph" class="staging-slot" :style="sizes.flexBox('graph')"><slot name="graph" /></div>
        <div class="resize-handle-h" @mousedown="sizes.start($event, 'graph', graph)" />
        <div class="staging-slot"><slot name="diff" /></div>
      </main>
      <div class="resize-handle-v" @mousedown="sizes.start($event, 'staging')" />
      <aside class="staging-right" :style="{ width: sizes.px('staging') }">
        <slot v-if="$slots.staging" name="staging" />
        <template v-else>
          <div ref="details" class="staging-slot" :style="sizes.flexBox('details')"><slot name="details" /></div>
          <div class="resize-handle-h" @mousedown="sizes.start($event, 'details', details)" />
          <div class="staging-slot"><slot name="files" /></div>
        </template>
      </aside>
    </template>
  </div>
</template>

<style scoped>
.staging-layout,
.staging-sources,
.staging-center,
.staging-right,
.staging-slot {
  display: flex;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.staging-layout,
.staging-center,
.staging-slot {
  flex: 1;
}

.staging-center,
.staging-sources,
.staging-right,
.staging-slot {
  flex-direction: column;
}

.staging-sources {
  max-width: 30%;
  background: var(--bg-secondary);
}

.staging-right {
  max-width: 48%;
  background: var(--bg-secondary);
}
</style>
