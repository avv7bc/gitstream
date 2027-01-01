<script setup lang="ts">
// Классическая раскладка GitStream (скины Default, Graphite):
//   Repositories / Branches | Graph | Details / Files
//   Diff — во всю ширину снизу.
// Панели приходят слотами из App.vue (см. src/layouts/README.md), здесь только
// их расстановка и drag-resize ручки. Размеры сохраняются в localStorage.
import { ref } from "vue";
import { usePanelResize } from "./usePanelResize";

const LAYOUT_KEY = "gitstream-layout";

const sizes = usePanelResize(LAYOUT_KEY, {
  sidebarWidth: { initial: 220, min: 120, axis: "x" },
  rightPaneWidth: { initial: 340, min: 180, axis: "x", invert: true },
  topRowHeight: { initial: null, min: 100, axis: "y" },
  detailsHeight: { initial: null, min: 60, axis: "y" },
  reposHeight: { initial: null, min: 60, axis: "y" },
});

const topRowEl = ref<HTMLElement | null>(null);
const detailsEl = ref<HTMLElement | null>(null);
const reposEl = ref<HTMLElement | null>(null);
</script>

<template>
  <div class="app-body layout-classic">
    <!-- LEFT SIDEBAR -->
    <aside class="left-sidebar" :style="{ width: sizes.px('sidebarWidth') }">
      <div
        ref="reposEl"
        class="repos-section"
        :style="sizes.flexBox('reposHeight')"
      >
        <slot name="repos" />
      </div>
      <div class="resize-handle-h" @mousedown="sizes.start($event, 'reposHeight', reposEl)" />
      <div class="branches-section">
        <slot name="branches" />
      </div>
      <slot name="update" />
    </aside>

    <div class="resize-handle-v" @mousedown="sizes.start($event, 'sidebarWidth')" />

    <!-- CENTER + RIGHT -->
    <div v-if="$slots.workspace" class="main-area">
      <slot name="workspace" />
    </div>
    <div v-else class="main-area">
      <!-- TOP ROW: Graph | (Commit Details + Files) -->
      <div ref="topRowEl" class="top-row" :style="sizes.flexBox('topRowHeight')">
        <div class="graph-pane">
          <slot name="graph" />
        </div>

        <div class="resize-handle-v" @mousedown="sizes.start($event, 'rightPaneWidth')" />

        <div class="right-pane" :style="{ width: sizes.px('rightPaneWidth') }">
          <div ref="detailsEl" class="details-pane" :style="sizes.flexBox('detailsHeight')">
            <slot name="details" />
          </div>
          <div class="resize-handle-h" @mousedown="sizes.start($event, 'detailsHeight', detailsEl)" />
          <div class="files-pane">
            <slot name="files" />
          </div>
        </div>
      </div>

      <div class="resize-handle-h" @mousedown="sizes.start($event, 'topRowHeight', topRowEl)" />

      <!-- BOTTOM ROW: Diff -->
      <div class="bottom-row">
        <div class="diff-pane">
          <slot name="diff" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-body {
  display: flex;
  flex: 1;
  overflow: hidden;
}

/* Left sidebar */
.left-sidebar {
  min-width: 120px;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.repos-section {
  flex: 1;
  overflow: hidden;
}

.branches-section {
  flex: 2;
  overflow: hidden;
  border-top: 1px solid var(--border-subtle);
}

/* Main area */
.main-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
}

/* Top row */
.top-row {
  flex: 1;
  display: flex;
  overflow: hidden;
}

.graph-pane {
  flex: 1;
  overflow: hidden;
  min-width: 0;
}

/* Right pane: details + files stacked */
.right-pane {
  min-width: 180px;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--border-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.details-pane {
  flex: 2;
  overflow: hidden;
}

.files-pane {
  flex: 3;
  overflow: hidden;
  border-top: 1px solid var(--border-subtle);
}

/* Bottom row */
.bottom-row {
  flex: 1;
  display: flex;
  overflow: hidden;
}

.diff-pane {
  flex: 1;
  overflow: hidden;
  min-width: 0;
}
</style>
