<script setup lang="ts">
import { useI18n } from "@/composables/useI18n";
import { useUpdate } from "@/composables/useUpdate";

const version = __APP_VERSION__;
const { i18n } = useI18n();
const { updateInfo, updateStage, canCheck, showUpdate, checkForUpdate, revealUpdate, openRelease } = useUpdate();
</script>

<template>
  <div class="updates embedded">
    <strong>GitStream <span class="versions">v{{ version }}</span></strong>
    <div class="controls">
      <button class="btn btn-secondary" :disabled="!canCheck" @click="checkForUpdate(true)">
        {{ updateStage === "checking" ? i18n.update.checking : i18n.update.check }}
      </button>
      <template v-if="updateInfo && !updateInfo.assets_pending">
        <button v-if="!showUpdate" class="btn btn-secondary" @click="revealUpdate">{{ i18n.update.show }}</button>
        <button class="btn btn-secondary" @click="openRelease">{{ i18n.update.changelog }} ↗</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.versions { font-variant-numeric: tabular-nums; color: var(--text-secondary); }
.controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
</style>
