// Общие части диалогов операций: контекст «репозиторий · ветка», превью
// git-команды и буквы статусов файлов.
//
// Подзаголовок шапки (.dialog-subtitle), превью команды в футере
// (.footer-cmd), подсказки клавиш на кнопках (.btn-kbd) и бейджи статусов
// (.file-status-badge) — опциональные хуки скинов: в dialogs.css они скрыты,
// скин включает их правилом `:root[data-skin="<id>"] …` (см.
// src/styles/skins/README.md).
import { computed } from "vue";
import { useRepo } from "@/composables/useRepo";
import type { FileState } from "@/types";

/** Имя текущего репозитория (последний сегмент пути) и текущая ветка. */
export function useDialogContext() {
  const { repoPath, repoInfo } = useRepo();
  const repoName = computed(() => {
    const path = (repoPath.value ?? "").replace(/[\\/]+$/, "");
    return path.split(/[\\/]/).pop() ?? "";
  });
  const branch = computed(() => repoInfo.value?.current_branch ?? "");
  return { repoName, branch };
}

// Аргумент для показа в превью команды: простые слова — как есть,
// остальное — в двойных кавычках (как набрал бы человек в shell).
export function shellArg(arg: string): string {
  if (/^[\w@%+=:,./^~-]+$/.test(arg)) return arg;
  return `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** `git …` из списка аргументов; пустые/null пропускаются. */
export function gitCmd(...args: Array<string | null | undefined | false>): string {
  return ["git", ...args.filter((a): a is string => !!a).map(shellArg)].join(" ");
}

/** Первая строка сообщения (для -m в превью). */
export function firstLine(message: string): string {
  return message.trim().split("\n")[0].trim();
}

const STATUS_LETTERS: Record<FileState, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  conflicted: "C",
  untracked: "?",
  unchanged: "·",
};

/** Буква статуса файла для бейджа (M/A/D/R/C/?). */
export function statusLetter(state: FileState): string {
  return STATUS_LETTERS[state] ?? "·";
}

const STATUS_I18N = {
  modified: "stModified",
  added: "stAdded",
  deleted: "stDeleted",
  renamed: "stRenamed",
  conflicted: "stConflicted",
  untracked: "stUntracked",
  unchanged: "stUnchanged",
} as const satisfies Record<FileState, string>;

/** Ключ подписи статуса в группе i18n.files (для title бейджа). */
export function statusI18nKey(state: FileState) {
  return STATUS_I18N[state] ?? "stModified";
}
