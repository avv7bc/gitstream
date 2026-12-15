// Тексты скина Workbench (дорожки коммита). Общие словари src/locales/* не
// трогаем — скин держит свои строки и выбирает их по useI18n().locale.
import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";

const ru = {
  changes: "Изменено",
  changesSub: "рабочая копия → index",
  staged: "Подготовлено",
  stagedSub: "index → следующий коммит",
  commit: "Коммит",
  stageAll: "Stage всё",
  unstageAll: "Unstage всё",
  stageOne: "Stage — в «Подготовлено» (→)",
  unstageOne: "Unstage — в «Изменено» (←)",
  partial: "частично",
  partialHint: "Часть изменений уже в индексе",
  emptyChanges: "Рабочая копия чистая. Изменённые файлы появятся здесь.",
  emptyStaged: "Перетащите сюда карточки или нажмите → на карточке, чтобы подготовить их к коммиту.",
  dropHere: "Отпустите, чтобы подготовить",
  summary: "Заголовок",
  summaryPlaceholder: "Кратко: что изменилось",
  description: "Описание",
  descriptionPlaceholder: "Зачем и как (необязательно)",
  longestLine: "длиннейшая строка",
  amend: "Amend",
  amendHint: "дописать в",
  amendPushedWarn: "HEAD уже в origin — после amend push потребует force-with-lease. Commit & Push отключён.",
  amendPushedNoPush: "Amend опубликованного HEAD: нажмите Commit, затем Push с отметкой «Force push» (force-with-lease)",
  willCommit: "Войдёт в коммит:",
  filesOne: "файл",
  filesFew: "файла",
  filesMany: "файлов",
  nothingStaged: "Ничего не подготовлено — перенесите файлы в «Подготовлено».",
  commitBtn: "Commit",
  commitPushBtn: "Commit & Push",
  commitHint: "Ctrl+Enter — Commit",
  noRepo: "Откройте репозиторий, чтобы начать работу.",
  worktree: "Рабочая копия",
  toWorktree: "К рабочей копии",
  changedN: "изменено",
  commitView: "Коммит",
  lanesAria: "Дорожки коммита",
  history: "История",
  showHistory: "Показать историю коммитов",
  hideHistory: "Свернуть историю в рейку",
  committed: "Коммит создан",
  author: "автор",
  stateLabels: {
    modified: "изменён",
    added: "добавлен",
    deleted: "удалён",
    renamed: "переименован",
    conflicted: "конфликт",
    untracked: "новый",
    unchanged: "без изменений",
  } as Record<string, string>,
};

type Dict = typeof ru;

const en: Dict = {
  changes: "Changed",
  changesSub: "working tree → index",
  staged: "Staged",
  stagedSub: "index → next commit",
  commit: "Commit",
  stageAll: "Stage all",
  unstageAll: "Unstage all",
  stageOne: "Stage — move to Staged (→)",
  unstageOne: "Unstage — move to Changed (←)",
  partial: "partial",
  partialHint: "Some changes are already in the index",
  emptyChanges: "Working tree is clean. Changed files will appear here.",
  emptyStaged: "Drag cards here or press → on a card to stage it for the commit.",
  dropHere: "Drop to stage",
  summary: "Summary",
  summaryPlaceholder: "Briefly: what changed",
  description: "Description",
  descriptionPlaceholder: "Why and how (optional)",
  longestLine: "longest line",
  amend: "Amend",
  amendHint: "append to",
  amendPushedWarn: "HEAD is already in origin — after amend, push will need force-with-lease. Commit & Push is off.",
  amendPushedNoPush: "Amending a published HEAD: click Commit, then Push with “Force push” checked (force-with-lease)",
  willCommit: "Goes into commit:",
  filesOne: "file",
  filesFew: "files",
  filesMany: "files",
  nothingStaged: "Nothing staged — move files to Staged.",
  commitBtn: "Commit",
  commitPushBtn: "Commit & Push",
  commitHint: "Ctrl+Enter — Commit",
  noRepo: "Open a repository to get started.",
  worktree: "Working tree",
  toWorktree: "Working tree",
  changedN: "changed",
  commitView: "Commit",
  lanesAria: "Commit lanes",
  history: "History",
  showHistory: "Show commit history",
  hideHistory: "Collapse history to a rail",
  committed: "Commit created",
  author: "author",
  stateLabels: {
    modified: "modified",
    added: "added",
    deleted: "deleted",
    renamed: "renamed",
    conflicted: "conflict",
    untracked: "new",
    unchanged: "unchanged",
  },
};

export function useWorkbenchI18n() {
  const { locale } = useI18n();
  const t = computed<Dict>(() => (locale.value === "ru" ? ru : en));
  /** «1 файл / 2 файла / 5 файлов» — русские формы множественного числа. */
  function filesWord(n: number): string {
    const d = t.value;
    if (locale.value !== "ru") return n === 1 ? d.filesOne : d.filesMany;
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return d.filesOne;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return d.filesFew;
    return d.filesMany;
  }
  return { t, filesWord };
}
