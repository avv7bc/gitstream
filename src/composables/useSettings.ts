import { ref, watch } from "vue";
import { invoke } from "@/composables/useProgress";
import { useI18n, type Lang } from "@/composables/useI18n";

export interface AppSettings {
  network_timeout_secs: number;
  background_fetch_minutes: number;
  close_to_tray: boolean;
  workbench_font_family: string;
  workbench_font_size: number;
  editor_font_family: string;
  editor_font_size: number;
  language: string;
  files_tree_view: boolean;
  files_show_all: boolean;
}

const TIMEOUT_OPTIONS = [5, 10, 15, 20, 25, 30, 60];
const DEFAULT_TIMEOUT = 10;
// Пустое имя шрифта = «шрифт скина»: --font-sans/--font-mono берутся из CSS
// активного скина (в Default это Ubuntu / Ubuntu Mono). Явно выбранный шрифт
// перекрывает шрифт любого скина.
const DEFAULT_WB_FONT_FAMILY = "";
const DEFAULT_WB_FONT_SIZE = 15;
const DEFAULT_ED_FONT_FAMILY = "";
// До 2.0 умолчания хранились явными именами — считаем их «шрифтом скина».
const LEGACY_WB_DEFAULT = "Ubuntu";
const LEGACY_ED_DEFAULT = "Ubuntu Mono";
const DEFAULT_ED_FONT_SIZE = 13;

// Берём только первое имя из CSS font-family строки — для совпадения с именами в <select>
function primaryFont(fontFamily: string): string {
  return fontFamily.split(",")[0].trim().replace(/['"]/g, "") || fontFamily;
}

const networkTimeoutSecs = ref<number>(DEFAULT_TIMEOUT);
export const backgroundFetchIntervals = [0, 1, 5, 15, 30, 60];
const backgroundFetchMinutes = ref(0);
const closeToTray = ref(true);
const workbenchFontFamily = ref<string>(DEFAULT_WB_FONT_FAMILY);
const workbenchFontSize = ref<number>(DEFAULT_WB_FONT_SIZE);
const editorFontFamily = ref<string>(DEFAULT_ED_FONT_FAMILY);
const editorFontSize = ref<number>(DEFAULT_ED_FONT_SIZE);
const filesTreeView = ref<boolean>(false);
const filesShowAll = ref<boolean>(false);

let persistTimer: ReturnType<typeof setTimeout> | null = null;

// Однократная миграция умолчаний до 2.0 («Ubuntu»/«Ubuntu Mono» → шрифт скина).
// Флаг нужен, чтобы явно выбранный потом Ubuntu не превращался обратно в «шрифт скина».
const FONT_MIGRATION_KEY = "gitstream-fonts-skin-migrated";
function fontMigrationDone(): boolean {
  try {
    return localStorage.getItem(FONT_MIGRATION_KEY) === "1";
  } catch {
    return false;
  }
}
function markFontMigrationDone() {
  try {
    localStorage.setItem(FONT_MIGRATION_KEY, "1");
  } catch {
    /* ignore */
  }
}

function normalizeFamily(raw: string | undefined, legacyDefault: string, migrate: boolean): string {
  const name = raw ? primaryFont(raw) : "";
  return migrate && name === legacyDefault ? "" : name;
}

function clampTimeout(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_TIMEOUT;
  if (TIMEOUT_OPTIONS.includes(v)) return v;
  return TIMEOUT_OPTIONS.reduce((best, o) =>
    Math.abs(o - v) < Math.abs(best - v) ? o : best
  );
}

function clampFontSize(v: number, min: number, max: number, def: number): number {
  if (!Number.isFinite(v) || v < min || v > max) return def;
  return Math.round(v);
}

function applyCssFonts() {
  const root = document.documentElement.style;
  const wb = workbenchFontFamily.value;
  const ed = editorFontFamily.value;
  if (wb) root.setProperty("--font-sans", `"${wb}", sans-serif`);
  else root.removeProperty("--font-sans");
  const n = workbenchFontSize.value;
  root.setProperty("--font-size", `${n}px`);
  root.setProperty("--font-size-sm", `${Math.max(n - 2, 11)}px`);
  root.setProperty("--font-size-xs", `${Math.max(n - 3, 10)}px`);
  if (ed) root.setProperty("--font-mono", `"${ed}", monospace`);
  else root.removeProperty("--font-mono");
  root.setProperty("--font-size-diff", `${editorFontSize.value}px`);
}

function scheduleSave() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushSettings, 400);
}

export function snapshotSettings(): AppSettings {
  const { locale } = useI18n();
  return {
    network_timeout_secs: networkTimeoutSecs.value,
    background_fetch_minutes: backgroundFetchMinutes.value,
    close_to_tray: closeToTray.value,
    workbench_font_family: workbenchFontFamily.value,
    workbench_font_size: workbenchFontSize.value,
    editor_font_family: editorFontFamily.value,
    editor_font_size: editorFontSize.value,
    language: locale.value,
    files_tree_view: filesTreeView.value,
    files_show_all: filesShowAll.value,
  };
}

let saving = Promise.resolve();
async function flushSettings() {
  if (!persistTimer) return saving;
  clearTimeout(persistTimer);
  persistTimer = null;
  const settings = snapshotSettings();
  saving = saving.then(() => invoke<void>("set_settings", { settings })).catch(() => {});
  return saving;
}

async function loadSettings() {
  const { setLocale } = useI18n();
  try {
    const s = await invoke<AppSettings>("get_settings");
    networkTimeoutSecs.value = clampTimeout(s.network_timeout_secs);
    if (backgroundFetchIntervals.includes(s.background_fetch_minutes)) {
      backgroundFetchMinutes.value = s.background_fetch_minutes;
    }
    closeToTray.value = s.close_to_tray !== false;
    const migrate = !fontMigrationDone();
    workbenchFontFamily.value = normalizeFamily(s.workbench_font_family, LEGACY_WB_DEFAULT, migrate);
    workbenchFontSize.value = clampFontSize(s.workbench_font_size, 11, 20, DEFAULT_WB_FONT_SIZE);
    editorFontFamily.value = normalizeFamily(s.editor_font_family, LEGACY_ED_DEFAULT, migrate);
    if (migrate) markFontMigrationDone();
    editorFontSize.value = clampFontSize(s.editor_font_size, 10, 24, DEFAULT_ED_FONT_SIZE);
    filesTreeView.value = !!s.files_tree_view;
    filesShowAll.value = !!s.files_show_all;
    if (s.language === "ru" || s.language === "en") {
      setLocale(s.language as Lang);
    }
  } catch {
    // defaults already set
  }
  applyCssFonts();
}

watch(networkTimeoutSecs, (v) => {
  const safe = clampTimeout(v);
  if (safe !== v) { networkTimeoutSecs.value = safe; return; }
  scheduleSave();
});

watch(workbenchFontFamily, () => { applyCssFonts(); scheduleSave(); });
watch(workbenchFontSize, (v) => {
  const safe = clampFontSize(v, 11, 20, DEFAULT_WB_FONT_SIZE);
  if (safe !== v) { workbenchFontSize.value = safe; return; }
  applyCssFonts(); scheduleSave();
});
watch(editorFontFamily, () => { applyCssFonts(); scheduleSave(); });
watch(editorFontSize, (v) => {
  const safe = clampFontSize(v, 10, 24, DEFAULT_ED_FONT_SIZE);
  if (safe !== v) { editorFontSize.value = safe; return; }
  applyCssFonts(); scheduleSave();
});

// Дерево папок / показ всех файлов — простые флаги: сохраняем при изменении.
watch(filesTreeView, () => scheduleSave());
watch(filesShowAll, () => scheduleSave());
watch(backgroundFetchMinutes, () => scheduleSave());
watch(closeToTray, scheduleSave);

export const settingsReady = loadSettings();

export function useSettings() {
  return {
    networkTimeoutSecs,
    backgroundFetchMinutes,
    closeToTray,
    flushSettings,
    workbenchFontFamily,
    workbenchFontSize,
    editorFontFamily,
    editorFontSize,
    filesTreeView,
    filesShowAll,
    scheduleSave,
  };
}
