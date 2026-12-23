<script setup lang="ts">
import { computed } from "vue";
import { useLog } from "@/composables/useLog";
import { useI18n } from "@/composables/useI18n";
import { useFiles } from "@/composables/useFiles";
import { useBranches } from "@/composables/useBranches";
import CommitLetters from "@/components/mail/CommitLetters.vue";

const { commits, selectedCommit } = useLog();
const { i18n, locale } = useI18n();
const { files, commitFiles, commitFilesOid } = useFiles();
const { branches } = useBranches();

// Выбрана рабочая копия — показываем сводку вместо пустой панели.
const isWorkingTree = computed(() => selectedCommit.value === "__worktree__");
const currentBranch = computed(() => branches.value.find((b) => b.is_current && !b.is_remote) ?? null);
const stagedCount = computed(() => files.value.filter((f) => f.staged === "staged" || f.staged === "partial").length);
const unstagedCount = computed(() => files.value.filter((f) => f.staged === "unstaged" || f.staged === "partial").length);

// Первая строка сообщения — тема, остальное — тело (скины оформляют их по-разному).
// Тело делим на ведущие переводы строк (bodySep) и сам текст (bodyText):
// в p.commit-msg (pre-wrap) они идут подряд и выглядят как раньше, а скин
// может вынести .commit-body-text отдельным блоком (без пустых строк сверху).
const subject = computed(() => commit.value?.message.split("\n", 1)[0] ?? "");
const bodyParts = computed(() => {
  const msg = commit.value?.message ?? "";
  const i = msg.indexOf("\n");
  if (i < 0) return { sep: "", text: "" };
  const rest = msg.slice(i);
  const sep = /^\s*\n/.exec(rest)?.[0] ?? "";
  return { sep, text: rest.slice(sep.length).trimEnd() };
});

// Сводка для заголовка панели (опциональный хук .panel-title-stats):
// «+N −N · N файлов» по файлам коммита, которые грузит FileList.
const commitStats = computed(() => {
  const c = commit.value;
  if (!c || commitFilesOid.value !== c.oid) return null;
  let add = 0;
  let del = 0;
  for (const f of commitFiles.value) {
    add += f.insertions;
    del += f.deletions;
  }
  const n = commitFiles.value.length;
  const cd = i18n.value.commitDetails;
  const form = new Intl.PluralRules(locale.value).select(n);
  const word = form === "one" ? cd.filesOne : form === "few" ? cd.filesFew : cd.filesMany;
  return { add, del, files: `${n} ${word}` };
});

const commit = computed(() => {
  if (!selectedCommit.value || selectedCommit.value === "__worktree__") return null;
  return commits.value.find((c) => c.oid === selectedCommit.value) ?? null;
});

const dateFormatter = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const formattedDate = computed(() => {
  if (!commit.value?.date) return "";
  const d = new Date(commit.value.date);
  if (isNaN(d.getTime())) return commit.value.date;
  return dateFormatter.format(d).replace(",", "");
});
</script>

<template>
  <div class="commit-details" @contextmenu.prevent>
    <div class="panel-title-bar">
      <span class="panel-title">{{ i18n.commitDetails.title }}</span>
      <!-- Опциональные хуки (скрыты; скин включает): короткий SHA и сводка изменений -->
      <span v-if="commit" class="panel-title-sha">{{ commit.short_oid }}</span>
      <span v-if="commitStats" class="panel-title-stats"><span class="stat-add">+{{ commitStats.add }}</span> <span class="stat-del">&minus;{{ commitStats.del }}</span> <span class="stat-files">· {{ commitStats.files }}</span></span>
      <span v-if="commit" class="panel-title-date">{{ formattedDate }}</span>
    </div>

    <div class="details-body" v-if="commit">
      <div class="details-top">
        <div class="details-info">
          <div class="detail-row">
            <span class="detail-label">{{ i18n.commitDetails.commit }}</span>
            <span class="detail-value hash">{{ commit.short_oid }}</span>
          </div>
          <div class="detail-row">
            <span class="detail-label">{{ i18n.commitDetails.by }}</span>
            <span class="detail-value author">{{ commit.author }}</span>
            <!-- Опциональный хук: дата рядом с автором (скрыта; скин включает) -->
            <span class="detail-value detail-date">· {{ formattedDate }}</span>
          </div>
          <div v-if="commit.parents.length" class="detail-row">
            <span class="detail-label">{{ commit.parents.length > 1 ? i18n.commitDetails.parents : i18n.commitDetails.parent }}</span>
            <span
              v-for="p in commit.parents"
              :key="p"
              class="detail-value hash link"
            >{{ p.slice(0, 8) }}</span>
          </div>
        </div>

        <div v-if="commit.refs.length" class="commit-refs">
          <span
            v-for="ref in commit.refs"
            :key="ref.name"
            class="ref-badge"
            :class="'ref-' + ref.kind"
          >
            {{ ref.name }}
          </span>
        </div>
      </div>

      <p class="commit-msg"><span class="commit-subject">{{ subject }}</span><template v-if="bodyParts.text"><span class="commit-body-sep">{{ bodyParts.sep }}</span><span class="commit-body commit-body-text">{{ bodyParts.text }}</span></template></p>
      <CommitLetters :commit="commit" />
    </div>

    <div v-else-if="isWorkingTree" class="details-body wt-summary">
      <div class="details-info">
        <div class="wt-summary-title">{{ i18n.commitDetails.workingTree }}</div>
        <div v-if="currentBranch" class="detail-row">
          <span class="detail-label">{{ i18n.commitDetails.branch }}</span>
          <span class="detail-value">{{ currentBranch.name }}</span>
        </div>
        <div v-if="currentBranch?.upstream" class="detail-row">
          <span class="detail-label">{{ i18n.commitDetails.upstream }}</span>
          <span class="detail-value">
            {{ currentBranch.upstream }}
            <span v-if="currentBranch.ahead" class="wt-ahead">↑{{ currentBranch.ahead }}</span>
            <span v-if="currentBranch.behind" class="wt-behind">↓{{ currentBranch.behind }}</span>
          </span>
        </div>
        <div class="detail-row">
          <span class="detail-label">{{ i18n.commitDetails.staged }}</span>
          <span class="detail-value wt-count">{{ stagedCount }}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">{{ i18n.commitDetails.unstaged }}</span>
          <span class="detail-value wt-count">{{ unstagedCount }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.commit-details {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.panel-title-bar {
  display: flex;
  align-items: center;
  height: 28px;
  padding: 0 8px;
  background: var(--bg-tertiary);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
  flex-shrink: 0;
}
/* Опциональные хуки заголовка: SHA и «+N −N · N файлов» (скрыты). */
.panel-title-sha,
.panel-title-stats {
  display: none;
}
.panel-title-date {
  margin-left: auto;
  font-family: var(--font-sans);
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
}

.details-body {
  padding: 10px 12px;
  overflow-y: auto;
  font-size: var(--font-size-xs);
  flex: 1;
  display: flex;
  flex-direction: column;
}

.details-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.details-info {
  flex: 1;
  min-width: 0;
}

.detail-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 4px;
  line-height: 1.6;
}

.detail-label {
  color: var(--text-muted);
  min-width: 48px;
  flex-shrink: 0;
}

.detail-value {
  color: var(--text-primary);
}
.detail-value.hash {
  font-family: var(--font-sans);
  color: var(--accent);
  font-size: var(--font-size-xs);
}
.detail-value.hash.link {
  cursor: pointer;
  text-decoration: underline;
  text-decoration-color: transparent;
}
.detail-value.hash.link:hover {
  text-decoration-color: var(--accent);
}
.detail-value.author {
  font-weight: 400;
}
/* Дата у автора — опциональный хук (скрыта; скин включает). */
.detail-value.detail-date {
  display: none;
  color: var(--text-muted);
}
.commit-msg {
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  white-space: pre-wrap;
  line-height: 1.4;
  margin-top: 8px;
  flex: 1;
}

.wt-summary-title {
  font-weight: 600;
  margin-bottom: 4px;
}
.wt-count {
  font-variant-numeric: tabular-nums;
}
.wt-ahead {
  color: var(--unpushed);
  margin-left: 6px;
}
.wt-behind {
  color: var(--accent);
  margin-left: 4px;
}

.commit-refs {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.ref-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: var(--font-size-xs);
  font-weight: 600;
  line-height: 16px;
}
.ref-local-branch {
  background: rgba(166, 227, 161, 0.2);
  color: var(--green);
}
.ref-remote-branch {
  background: rgba(137, 180, 250, 0.15);
  color: var(--blue);
}
.ref-tag {
  background: rgba(249, 226, 175, 0.15);
  color: var(--yellow);
}
.ref-head {
  background: rgba(243, 139, 168, 0.2);
  color: var(--red);
}
</style>
