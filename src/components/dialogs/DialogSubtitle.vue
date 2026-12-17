<script setup lang="ts">
// Подзаголовок шапки диалога — контекст операции. По умолчанию
// «<репозиторий> · <ветка>»; text — явный объект операции (ветка, тег, файл).
// Опциональный хук скинов: в dialogs.css скрыт, скин показывает его сам.
import { computed } from "vue";
import { useDialogContext } from "./dialogParts";

const props = withDefaults(defineProps<{
  /** Явный текст вместо «репозиторий · ветка». */
  text?: string | null;
  /** Показывать text моноширинным (имя ветки/тега/путь). */
  mono?: boolean;
  /** В режиме по умолчанию — добавлять ли текущую ветку. */
  branch?: boolean;
}>(), { text: null, mono: false, branch: true });

const { repoName, branch: currentBranch } = useDialogContext();
const showBranch = computed(() => props.branch && !!currentBranch.value);
const full = computed(() =>
  props.text ?? (showBranch.value ? `${repoName.value} · ${currentBranch.value}` : repoName.value),
);
</script>

<template>
  <span v-if="full" class="dialog-subtitle" :title="full">
    <span v-if="text" :class="{ 'dialog-subtitle-ref': mono }">{{ text }}</span>
    <template v-else>{{ repoName }}<template v-if="showBranch"> · <span class="dialog-subtitle-ref">{{ currentBranch }}</span></template></template>
  </span>
</template>
