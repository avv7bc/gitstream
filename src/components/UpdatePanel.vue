<script setup lang="ts">
import { computed, useId } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "@/composables/useI18n";
import { useUpdate } from "@/composables/useUpdate";

defineProps<{ embedded?: boolean; blocked: boolean }>();
defineEmits<{ apply: [] }>();
const cardId = useId();
const version = __APP_VERSION__;
const { i18n } = useI18n();
const t = computed(() => i18n.value.update);
const {
  updateInfo: info, updateStage: stage, updateError: error, updateProgress, percent, showUpdate,
  autoDownload, setAutoDownload, canCheck, checkForUpdate, dismissUpdate, revealUpdate, downloadUpdate,
} = useUpdate();

const failed = computed(() => !!error.value && error.value !== t.value.cancelled);
const manual = computed(() => info.value?.install_kind === "manual");
const apply = computed(() => stage.value === "ready" || stage.value === "installed");
const busy = computed(() => ["checking", "downloading", "installing", "restarting"].includes(stage.value));
const title = computed(() => {
  const u = t.value;
  if (stage.value === "idle") return u.title;
  if (error.value === u.cancelled) return u.ready;
  if (error.value) {
    if (stage.value === "available") return u.downloadFailed;
    if (stage.value === "installed") return u.restartFailed;
    if (stage.value === "ready") return u.installFailed;
  }
  return u[stage.value];
});
const label = computed(() => {
  if (failed.value) return t.value.failed;
  if (stage.value === "downloading" && percent.value !== null) return `${t.value.progress} · ${percent.value}%`;
  if (stage.value === "available") return `${t.value.update} · v${info.value?.version}`;
  return title.value;
});
const progressText = computed(() => {
  const p = updateProgress.value;
  if (!p?.total) return t.value.downloadStarting;
  const mb = (n: number) => String(Math.round(n / 1024 / 1024));
  return t.value.downloadProgress.replace("{done}", mb(p.done)).replace("{total}", mb(p.total));
});

async function openRelease() {
  const url = info.value?.release_url;
  if (!url) return;
  try {
    await invoke("open_url", { url });
  } catch {
    window.open(url, "_blank", "noopener");
  }
}
</script>

<template>
  <div v-if="embedded || showUpdate" class="updates" :class="{ embedded, failed, ready: apply && !failed }">
    <button v-if="!embedded" type="button" class="update-pill" :popovertarget="cardId" :title="title" :aria-label="label">
      <svg viewBox="0 0 20 20" width="16" height="16" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path v-if="error" d="M10 6v5m0 3v.1M2 10a8 8 0 1 0 16 0 8 8 0 1 0-16 0"/>
        <g v-else-if="busy" class="spinner"><path d="M10 2a8 8 0 1 1-8 8"/></g>
        <path v-else-if="apply" d="M2 10a8 8 0 1 0 16 0 8 8 0 1 0-16 0m5 0 2 2 4-5"/>
        <path v-else d="M10 14V3m-4 4 4-4 4 4M3 13v3h14v-3"/>
      </svg>
      <span>{{ label }}</span>
      <svg class="chevron" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="m2 8 4-4 4 4"/></svg>
      <i v-if="stage === 'downloading'" :style="{ width: (percent ?? 0) + '%' }" />
    </button>
    <section :id="cardId" :popover="embedded ? undefined : 'auto'" class="update-card" :aria-label="t.title">
      <header>
        <img src="/icon.png" alt="" width="24" height="24">
        <strong>GitStream</strong>
        <span class="versions">v{{ version }}<b v-if="info"> → v{{ info.version }}</b></span>
        <button v-if="!embedded" :popovertarget="cardId" popovertargetaction="hide" :aria-label="t.hide" :title="t.hide" class="minimize">
          <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2 8h10"/></svg>
        </button>
      </header>
      <div class="body">
        <strong role="status">{{ title }}</strong>
        <template v-if="stage === 'downloading'">
          <div class="metrics"><span>{{ progressText }}</span><span v-if="percent !== null">{{ percent }}%</span></div>
          <progress :value="percent ?? undefined" max="100" :aria-label="t.downloading" />
        </template>
        <p v-else-if="error" :class="{ reason: error !== t.cancelled }">{{ error }}</p>
        <p v-else-if="stage === 'ready' && info?.install_kind !== 'appimage'">{{ t.readyToInstall }}</p>
        <p v-else-if="stage === 'installed'">{{ t.restartToFinish }}</p>
        <p v-else-if="stage === 'available' && manual">{{ t.manualHint }}</p>
        <p v-if="apply && blocked">{{ t.waitNetwork }}</p>
      </div>
      <footer>
        <button v-if="info && !(manual && stage === 'available')" class="notes" @click="openRelease">{{ t.changelog }} ↗</button>
        <button v-if="!embedded && !busy" @click="dismissUpdate">{{ t.later }}</button>
        <button v-if="apply" class="primary" :disabled="blocked" @click="$emit('apply')">
          {{ stage === 'installed' ? t.restart : t.install }}
        </button>
        <button v-else-if="stage === 'available'" class="primary" @click="manual ? openRelease() : downloadUpdate()">
          {{ manual ? t.manual : error ? t.retry : t.download }}
        </button>
        <button v-else-if="canCheck" class="primary" @click="checkForUpdate(true)">{{ error ? t.retry : t.check }}</button>
      </footer>
    </section>
    <template v-if="embedded">
      <div v-if="info && !info.assets_pending && !busy" class="controls">
        <button v-if="!showUpdate" @click="revealUpdate">{{ t.show }}</button>
        <button v-if="stage === 'available'" @click="checkForUpdate(true)">{{ t.check }}</button>
      </div>
      <label>
        <input type="checkbox" :checked="autoDownload" @change="setAutoDownload(($event.target as HTMLInputElement).checked)">
        {{ t.auto }}
      </label>
      <p>{{ t.autoHint }}</p>
    </template>
  </div>
</template>

<style scoped>
.updates {
  --signal: var(--accent);
  flex: none;
  min-width: 0;
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  line-height: 1.4;
}
.updates.ready { --signal: var(--green); }
.updates.failed { --signal: var(--red); }
.updates:not(.embedded) { margin: 6px 8px; container-type: inline-size; }
.update-pill {
  display: flex;
  position: relative;
  align-items: center;
  gap: 7px;
  overflow: hidden;
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  font-size: var(--font-size-xs);
  color: var(--text-primary);
  background: color-mix(in srgb, var(--signal) 10%, var(--bg-primary));
}
.update-pill svg { flex: none; color: var(--signal); }
.update-pill span { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.update-pill .chevron { margin-left: auto; color: var(--text-secondary); }
.update-pill i { position: absolute; bottom: 0; left: 0; height: 2px; background: var(--signal); }
.fx-rail .updates { width: 34px; margin: 0; }
@container (width < 85px) {
  .update-pill { justify-content: center; }
  .update-pill span, .update-pill .chevron { display: none; }
}
.update-card {
  background: var(--bg-primary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  color: var(--text-primary);
  padding: 0;
  overflow: hidden;
  font-size: var(--font-size-sm);
  overflow-wrap: anywhere;
}
.update-card[popover] {
  position: fixed;
  inset: auto auto calc(var(--statusbar-height) + 48px) 8px;
  margin: 0;
  width: min(378px, calc(100vw - 16px));
  max-height: calc(100vh - var(--statusbar-height) - 60px);
  overflow: auto;
  box-shadow: 0 6px 24px #0003;
}
.fx-rail .update-card[popover] { left: 52px; width: min(378px, calc(100vw - 60px)); }
header, footer, .metrics, label, .controls { display: flex; align-items: center; gap: 7px; }
header { padding: 10px 12px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-subtle); }
.versions, .metrics { font-variant-numeric: tabular-nums; color: var(--text-secondary); font-size: var(--font-size-xs); }
.versions b { color: var(--text-primary); }
.body { padding: 12px; }
.metrics { justify-content: space-between; margin: 7px 0 4px; }
progress { display: block; width: 100%; height: 6px; accent-color: var(--accent); }
p { margin: 4px 0 0; color: var(--text-secondary); }
.reason { color: var(--red); user-select: text; max-height: 8em; overflow-y: auto; }
footer, .controls { flex-wrap: wrap; justify-content: flex-end; padding: 0 10px 10px; }
footer:empty { display: none; }
button { cursor: pointer; border-radius: var(--radius-lg); }
.update-card button, .controls button { padding: 5px 8px; color: var(--text-secondary); font-size: var(--font-size-xs); }
.update-card .minimize { display: flex; margin-left: auto; padding: 4px; }
.update-card .notes { margin-right: auto; color: var(--accent); padding-inline: 3px; }
.update-card .primary { background: var(--text-primary); color: var(--bg-primary); font-weight: 600; }
button:hover:not(:disabled) { background: var(--bg-hover); }
button.primary:hover:not(:disabled) { background: var(--text-secondary); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button:disabled { opacity: .5; cursor: not-allowed; }
label { margin-top: 16px; }
.controls { padding: 6px 0 0; }
@media (prefers-reduced-motion: no-preference) {
  .spinner { transform-origin: center; animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
}
</style>
