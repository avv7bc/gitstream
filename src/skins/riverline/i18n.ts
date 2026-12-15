import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";

// Тексты собственных элементов скина Riverline (река, панель «Список»).
// Общие словари src/locales/* не трогаем — выбор по useI18n().locale.

const ru = {
  title: "Течение",
  allBranches: "все ветки",
  riverAria: "Граф истории: ←/→ — предыдущий/следующий коммит",
  legendPushed: "в remote",
  legendUnpushed: "не запушено",
  legendWorktree: "рабочая копия",
  legendTag: "тег",
  toSource: "Исток",
  toSourceTitle: "К самому старому загруженному коммиту (дальше история подгрузится)",
  toHead: "К HEAD",
  toHeadTitle: "Выбрать HEAD и прокрутить к нему",
  list: "Список",
  listTitle: "Вертикальный список коммитов: фильтр, контекстное меню, клавиатура",
  loaded: (n: number, more: boolean) => `${n}${more ? "+" : ""} ${plural(n, "коммит", "коммита", "коммитов")}`,
  loading: "подгрузка…",
  allHistory: "вся история",
  minimapAria: "Мини-карта истории: перетащите рамку",
  noRepo: "Откройте репозиторий — история потечёт здесь",
  worktree: "Рабочая копия",
  uncommitted: "не закоммичено",
  changed: (n: number) => `${n} ${plural(n, "изменённый файл", "изменённых файла", "изменённых файлов")}`,
  clean: "изменений нет",
  unpushed: "не запушен",
  hintCommit: "клик — выбрать · ПКМ — меню",
  hintWorktree: "двойной клик — коммит (Ctrl+K)",
  resizeRiver: "Изменить высоту реки",
  resizeList: "Изменить ширину списка",
  listAria: "Список коммитов",
  tabsAria: "Детали коммита и файлы",
  tabDetails: "Коммит",
  tabFiles: "Файлы",
};

type Dict = typeof ru;

const en: Dict = {
  title: "Stream",
  allBranches: "all branches",
  riverAria: "History graph: ←/→ — previous/next commit",
  legendPushed: "on remote",
  legendUnpushed: "unpushed",
  legendWorktree: "working tree",
  legendTag: "tag",
  toSource: "Source",
  toSourceTitle: "To the oldest loaded commit (more history loads further)",
  toHead: "To HEAD",
  toHeadTitle: "Select HEAD and scroll to it",
  list: "List",
  listTitle: "Vertical commit list: filter, context menu, keyboard",
  loaded: (n: number, more: boolean) => `${n}${more ? "+" : ""} commits`,
  loading: "loading…",
  allHistory: "all history",
  minimapAria: "History minimap: drag the frame",
  noRepo: "Open a repository — its history will flow here",
  worktree: "Working tree",
  uncommitted: "uncommitted",
  changed: (n: number) => `${n} changed file${n === 1 ? "" : "s"}`,
  clean: "no changes",
  unpushed: "unpushed",
  hintCommit: "click — select · right-click — menu",
  hintWorktree: "double-click — commit (Ctrl+K)",
  resizeRiver: "Resize the river",
  resizeList: "Resize the list",
  listAria: "Commit list",
  tabsAria: "Commit details and files",
  tabDetails: "Commit",
  tabFiles: "Files",
};

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

export function useRiverlineI18n() {
  const { locale } = useI18n();
  const t = computed<Dict>(() => (locale.value === "ru" ? ru : en));
  return { t, locale };
}
