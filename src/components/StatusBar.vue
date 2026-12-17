<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from "vue";
import { useRepo } from "@/composables/useRepo";
import { useBranches } from "@/composables/useBranches";
import { useFiles } from "@/composables/useFiles";
import { useI18n } from "@/composables/useI18n";
import { useLastOperation } from "@/composables/useLastOperation";
import { useProgress, logOpen, toggleLog } from "@/composables/useProgress";

const { repoInfo, repoPath } = useRepo();
const { isWorking, progressLabel, networkProgressLog } = useProgress();
const { branches } = useBranches();
const { files } = useFiles();
const { lastOperation } = useLastOperation();
const { i18n, locale } = useI18n();

const currentBranchInfo = computed(() => branches.value.find((b) => b.is_current));
const ahead = computed(() => currentBranchInfo.value?.ahead ?? 0);
const behind = computed(() => currentBranchInfo.value?.behind ?? 0);
const upstream = computed(() => currentBranchInfo.value?.upstream ?? null);

// Ниже — опциональные элементы (имя репозитория, upstream, сводка изменений,
// последняя операция, подпись Git output): в scoped-стилях скрыты, скины
// включают их сами (см. src/styles/skins/README.md).
const repoName = computed(() => {
  const p = repoPath.value ?? repoInfo.value?.path ?? "";
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
});

function fmt(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
}

const changesText = computed(() => {
  const list = files.value.filter((f) => f.staged !== "unchanged");
  if (list.length === 0) return "";
  const n = list.length;
  const t = i18n.value.statusBar;
  // Русские формы: 1 изменение, 2–4 изменения, 5+ изменений (11–14 — «много»).
  const mod10 = n % 10;
  const mod100 = n % 100;
  const form =
    locale.value !== "ru"
      ? n === 1 ? t.changesOne : t.changesMany
      : mod10 === 1 && mod100 !== 11
        ? t.changesOne
        : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
          ? t.changesFew
          : t.changesMany;
  const staged = list.filter((f) => f.staged === "staged" || f.staged === "partial").length;
  const parts = [fmt(form, { n })];
  if (staged > 0) parts.push(fmt(t.staged, { n: staged }));
  return parts.join(" · ");
});

// «N мин назад» пересчитывается раз в 30 с, пока есть последняя операция.
const now = ref(Date.now());
let nowTimer: ReturnType<typeof setInterval> | null = null;
watch(
  lastOperation,
  (op) => {
    now.value = Date.now();
    if (op && !nowTimer) nowTimer = setInterval(() => { now.value = Date.now(); }, 30_000);
    if (!op && nowTimer) {
      clearInterval(nowTimer);
      nowTimer = null;
    }
  },
  { immediate: true },
);
onUnmounted(() => {
  if (nowTimer) clearInterval(nowTimer);
});

const lastOpText = computed(() => {
  const op = lastOperation.value;
  if (!op) return "";
  const t = i18n.value.statusBar;
  const mins = Math.max(0, Math.floor((now.value - op.at) / 60_000));
  const ago =
    mins < 1 ? t.justNow : mins < 60 ? fmt(t.minutesAgo, { n: mins }) : fmt(t.hoursAgo, { n: Math.floor(mins / 60) });
  return fmt(t.lastOp, { op: op.sha ? `${op.name} ${op.sha}` : op.name, ago });
});
</script>

<template>
  <div class="statusbar" @contextmenu.prevent>
    <div class="statusbar-left">
      <template v-if="repoInfo">
        <span v-if="repoName" class="statusbar-repo" :title="repoPath ?? repoInfo.path">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">
            <path d="M3.5 2.5H12v11H4.6a1.1 1.1 0 0 1-1.1-1.1z"/>
            <path d="M3.5 12.4a1.1 1.1 0 0 1 1.1-1.1H12"/>
          </svg>
          <span class="statusbar-repo-name">{{ repoName }}</span>
        </span>
        <span class="branch-indicator" :title="repoInfo.current_branch">
          <svg class="codicon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path fill-rule="evenodd" clip-rule="evenodd" d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.492 2.492 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/>
          </svg>
          <span class="branch-name">{{ repoInfo.current_branch }}</span>
          <span v-if="upstream" class="statusbar-upstream" :title="i18n.statusBar.upstream.replace('{name}', upstream)">→ {{ upstream }}</span>
        </span>
        <span class="sync-indicator" :title="`Behind ${behind}, Ahead ${ahead}`">
          <span v-if="behind > 0" class="behind">{{ behind }}</span>
          <svg class="codicon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path fill-rule="evenodd" clip-rule="evenodd" d="M2.006 8.267L.78 9.5 0 8.73l2.09-2.07.76.01 2.09 2.12-.76.76-1.167-1.18a5 5 0 0 0 9.4 1.983l.813.597a6 6 0 0 1-11.22-2.683zm10.99-.466L11.76 6.55l-.76.77 2.09 2.11.76.01 2.09-2.07-.75-.76-1.194 1.18a6 6 0 0 0-11.11-2.92l.81.594a5 5 0 0 1 9.3 2.346z"/>
          </svg>
          <span v-if="ahead > 0" class="ahead">{{ ahead }}</span>
        </span>
        <span v-if="changesText" class="statusbar-changes">{{ changesText }}</span>
      </template>
    </div>

    <div class="statusbar-center">
      <span
        v-if="isWorking || networkProgressLog.length > 0"
        class="status-message progress"
        :class="{ clickable: networkProgressLog.length > 0, busy: isWorking }"
        :title="networkProgressLog.length > 0 ? i18n.statusBar.showLog : undefined"
        @click="toggleLog"
      >
        <span>{{ progressLabel }}</span>
        <svg v-if="networkProgressLog.length > 0" class="log-chevron" :class="{ open: logOpen }" width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
          <path fill-rule="evenodd" clip-rule="evenodd" d="M7.976 10.072l-4.357-4.357.62-.618L7.976 8.837l3.737-3.74.62.618z"/>
        </svg>
      </span>
    </div>

    <div class="statusbar-right">
      <span v-if="lastOpText" class="statusbar-last-op">{{ lastOpText }}</span>
      <slot />
      <span class="git-output-btn" :class="{ active: logOpen }" :title="`${i18n.statusBar.gitOutput} (Alt+O)`" @click="toggleLog">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
          <path fill-rule="evenodd" clip-rule="evenodd" d="M2 2.5A.5.5 0 0 1 2.5 2h11a.5.5 0 0 1 .5.5v9a.5.5 0 0 1-.5.5H9.207l-2.854 2.854A.5.5 0 0 1 5.5 14.5V12H2.5a.5.5 0 0 1-.5-.5v-9zm1 .5v8h3.5a.5.5 0 0 1 .5.5v2.293L9.293 11.5a.5.5 0 0 1 .354-.146H13V3H3zm1 2h7v1H4V5zm0 2h7v1H4V7zm0 2h4v1H4V9z"/>
        </svg>
        <span class="git-output-label">{{ i18n.statusBar.gitOutput }}</span>
        <kbd class="git-output-kbd">Ctrl+O</kbd>
      </span>
    </div>
  </div>
</template>

<style scoped>
.statusbar {
  display: flex;
  align-items: center;
  height: var(--statusbar-height);
  padding: 0;
  background: var(--statusbar-bg);
  font-family: var(--font-sans);
  font-size: var(--font-size-xs);
  color: var(--statusbar-fg);
  user-select: none;
}

.statusbar-left {
  display: flex;
  align-items: center;
  height: 100%;
}

.branch-indicator {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  padding: 0 6px;
  color: var(--statusbar-fg);
  cursor: default;
}
.branch-indicator:hover {
  background: var(--statusbar-hover);
}
.branch-name {
  font-weight: 400;
}
.codicon {
  flex-shrink: 0;
}

.sync-indicator {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 100%;
  padding: 0 6px;
  color: var(--statusbar-fg);
  cursor: default;
}
.sync-indicator:hover {
  background: var(--statusbar-hover);
}

.statusbar-center {
  flex: 1;
  min-width: 0;
  text-align: center;
  overflow: hidden;
}

.statusbar-right {
  display: flex;
  align-items: center;
  height: 100%;
  padding: 0 4px;
}

.git-output-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 0 6px;
  cursor: pointer;
  color: var(--statusbar-fg-muted, #7f849c);
  opacity: 0.7;
}
.git-output-btn:hover,
.git-output-btn.active {
  color: var(--statusbar-fg, #cdd6f4);
  opacity: 1;
}

/* Опциональные элементы: скрыты, скины включают их сами. */
.statusbar-repo,
.statusbar-upstream,
.statusbar-changes,
.statusbar-last-op,
.git-output-label,
.git-output-btn .git-output-kbd {
  /* .git-output-btn — чтобы перебить общие правила скинов для kbd
     (у Focus `:root[data-skin="focus"] kbd` — (0,2,1)). */
  display: none;
}

.status-message {
  display: block;
  color: var(--statusbar-fg-muted);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.status-message.progress {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  overflow: hidden;
}

.status-message.progress span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.status-message.clickable {
  cursor: pointer;
}
.status-message.clickable:hover {
  color: var(--statusbar-fg);
}

.log-chevron {
  flex-shrink: 0;
  transition: transform 0.15s ease;
}
.log-chevron.open {
  transform: rotate(180deg);
}
</style>
