<script setup lang="ts">
import { activeMail, mailDialog } from "@/composables/useMail";
// Командная палитра скина Focus (Ctrl+P). Фаззи-поиск по реальным данным:
// действия (через событие action раскладки), локальные ветки (checkout),
// коммиты (выбор в графе), файлы рабочей копии (diff).
// Префиксы: `>` действия, `@` ветки, `#` коммиты, `/` файлы.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import type { LayoutAction } from "@/layouts";
import { useBranches } from "@/composables/useBranches";
import { useLog } from "@/composables/useLog";
import { useFiles } from "@/composables/useFiles";
import { useDiff } from "@/composables/useDiff";
import { useRepo } from "@/composables/useRepo";
import { useAuth } from "@/composables/useAuth";
import { closeLog, logError } from "@/composables/useProgress";
import FxIcon from "./FxIcon.vue";
import type { FxIconName } from "./icons";
import { useFocusI18n } from "./i18n";
import {
  fuzzyMatch,
  parseQuery,
  SCOPE_PREFIX,
  toSegments,
  type PaletteScope,
  type Segment,
} from "./fuzzy";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  action: [action: LayoutAction];
  /** Пользователь выбрал файл из палитры — раскладка раскрывает лист diff. */
  fileSelected: [path: string];
}>();

const t = useFocusI18n();
const { repoPath } = useRepo();
const { branches, checkout } = useBranches();
const { commits, selectedCommit } = useLog();
const { files, selectedFile, selectedPaths } = useFiles();
const { diffFile } = useDiff();
const { current: authPrompt } = useAuth();

type Kind = "action" | "branch" | "commit" | "file";

interface PItem {
  id: string;
  kind: Kind;
  icon: FxIconName;
  label: Segment[];
  mono: boolean;
  hint: string;
  keys?: string[];
  tag?: string;
  enter: string;
  score: number;
  run: () => void | Promise<void>;
}

interface PGroup {
  kind: Kind;
  title: string;
  total: number;
  items: PItem[];
}

const raw = ref("");
const active = ref(0);
const inputEl = ref<HTMLInputElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
let returnFocus: HTMLElement | null = null;

const parsed = computed(() => parseQuery(raw.value));

const SCOPES: { id: PaletteScope; prefix: string }[] = [
  { id: "all", prefix: "" },
  { id: "branch", prefix: "@" },
  { id: "action", prefix: ">" },
  { id: "commit", prefix: "#" },
  { id: "file", prefix: "/" },
];

function scopeTitle(id: PaletteScope): string {
  const p = t.value.palette;
  return { all: p.all, action: p.actions, branch: p.branches, commit: p.commits, file: p.files }[id];
}

// --- Источники ---------------------------------------------------------

const ACTIONS: { id: LayoutAction; icon: FxIconName; keys?: string[]; needsRepo: boolean }[] = [
  { id: "commit", icon: "commit", keys: ["Ctrl", "K"], needsRepo: true },
  { id: "push", icon: "push", keys: ["Alt", "PgUp"], needsRepo: true },
  { id: "pull", icon: "pull", keys: ["Alt", "PgDn"], needsRepo: true },
  { id: "fetch", icon: "fetch", needsRepo: true },
  { id: "stash", icon: "stash", needsRepo: true },
  { id: "checkout", icon: "checkout", needsRepo: true },
  { id: "create-branch", icon: "branch", keys: ["F7"], needsRepo: true },
  { id: "create-tag", icon: "tag", keys: ["Shift", "F7"], needsRepo: true },
  { id: "settings", icon: "sliders", keys: ["Alt", "P"], needsRepo: false },
  { id: "stats", icon: "chart", needsRepo: true },
  { id: "refresh", icon: "sync", needsRepo: true },
];

function actionItems(q: string): PItem[] {
  const out: PItem[] = [];
  for (const a of ACTIONS) {
    if (a.needsRepo && !repoPath.value) continue;
    const [label, hint] = t.value.actions[a.id] ?? [a.id, ""];
    // Ищем и по подписи, и по английскому id (push/pull/…), и по описанию.
    const m = fuzzyMatch(q, label);
    const alt = m ? null : fuzzyMatch(q, `${a.id} ${hint}`);
    if (!m && !alt) continue;
    out.push({
      id: `a:${a.id}`,
      kind: "action",
      icon: a.icon,
      label: toSegments(label, m?.positions ?? []),
      mono: false,
      hint,
      keys: a.keys,
      enter: t.value.palette.run,
      score: m ? m.score : (alt?.score ?? 0) - 20,
      run: () => emit("action", a.id),
    });
  }
  return out;
}

function branchItems(q: string): PItem[] {
  if (!repoPath.value) return [];
  const out: PItem[] = [];
  for (const b of branches.value) {
    if (b.is_remote) continue;
    const m = fuzzyMatch(q, b.name);
    if (!m) continue;
    const parts: string[] = [];
    if (b.upstream) parts.push(b.upstream);
    if (b.ahead) parts.push(`↑${b.ahead}`);
    if (b.behind) parts.push(`↓${b.behind}`);
    out.push({
      id: `b:${b.name}`,
      kind: "branch",
      icon: "branch",
      label: toSegments(b.name, m.positions),
      mono: true,
      hint: parts.join("  "),
      tag: b.is_current ? t.value.palette.current : undefined,
      enter: b.is_current ? "" : t.value.palette.checkout,
      // Текущая ветка — в конец при пустом запросе, она уже выбрана.
      score: m.score + (b.is_current && !q ? -1 : 0),
      run: b.is_current ? () => undefined : () => doCheckout(b.name),
    });
  }
  return out;
}

function commitItems(q: string): PItem[] {
  if (!repoPath.value) return [];
  const out: PItem[] = [];
  const ql = q.toLowerCase();
  for (const c of commits.value) {
    const subject = c.message.split("\n")[0];
    let m = fuzzyMatch(q, subject);
    let score = m?.score ?? -Infinity;
    // SHA — только по префиксу, автор — подстрокой.
    if (ql && c.oid.startsWith(ql)) {
      score = Math.max(score, 200 + ql.length);
      m = m ?? { score, positions: [] };
    } else if (ql && c.author.toLowerCase().includes(ql)) {
      score = Math.max(score, 40);
      m = m ?? { score, positions: [] };
    }
    if (!m) continue;
    out.push({
      id: `c:${c.oid}`,
      kind: "commit",
      icon: "commit",
      label: toSegments(subject, m.positions),
      mono: false,
      hint: `${c.short_oid} · ${c.author}`,
      enter: t.value.palette.select,
      score,
      run: () => selectCommit(c.oid),
    });
  }
  return out;
}

function fileItems(q: string): PItem[] {
  if (!repoPath.value) return [];
  const out: PItem[] = [];
  for (const f of files.value) {
    if (f.state === "unchanged") continue;
    const m = fuzzyMatch(q, f.path);
    if (!m) continue;
    const slash = f.path.lastIndexOf("/");
    const name = f.path.slice(slash + 1);
    const dir = slash >= 0 ? f.path.slice(0, slash) : "";
    const offset = slash + 1;
    const namePos = m.positions.filter((p) => p >= offset).map((p) => p - offset);
    const st = t.value.palette.states[f.state] ?? "";
    const stg = f.staged === "staged" ? t.value.palette.staged : f.staged === "partial" ? t.value.palette.partial : "";
    out.push({
      id: `f:${f.path}`,
      kind: "file",
      icon: "file",
      label: toSegments(name, namePos),
      mono: true,
      hint: [dir, st, stg].filter(Boolean).join(" · "),
      enter: t.value.palette.open,
      score: m.score + (namePos.length === m.positions.length && q ? 10 : 0),
      run: () => selectFile(f.path, f.staged === "staged"),
    });
  }
  return out;
}

const LIMIT_ALL = 6;
const LIMIT_SCOPED = 80;

const groups = computed<PGroup[]>(() => {
  const { scope, query } = parsed.value;
  const p = t.value.palette;
  const defs: { kind: Kind; title: string; build: (q: string) => PItem[] }[] = [
    { kind: "action", title: p.actions, build: actionItems },
    { kind: "branch", title: p.branches, build: branchItems },
    { kind: "commit", title: p.commits, build: commitItems },
    { kind: "file", title: p.files, build: fileItems },
  ];
  const out: PGroup[] = [];
  for (const d of defs) {
    if (scope !== "all" && scope !== d.kind) continue;
    let items = d.build(query);
    // Без запроса сохраняем естественный порядок (лог — по времени), иначе — по очкам.
    if (query) items = items.slice().sort((a, b) => b.score - a.score);
    else if (d.kind === "branch") items = items.slice().sort((a, b) => b.score - a.score);
    const total = items.length;
    const limit = scope === "all" ? (d.kind === "action" && !query ? ACTIONS.length : LIMIT_ALL) : LIMIT_SCOPED;
    if (total) out.push({ kind: d.kind, title: d.title, total, items: items.slice(0, limit) });
  }
  // В режиме «Все» с запросом — группа с лучшим совпадением первой.
  if (scope === "all" && query) {
    out.sort((a, b) => (b.items[0]?.score ?? 0) - (a.items[0]?.score ?? 0));
  }
  return out;
});

const flat = computed<PItem[]>(() => groups.value.flatMap((g) => g.items));

watch(raw, () => {
  active.value = 0;
});
watch(flat, (list) => {
  if (active.value >= list.length) active.value = Math.max(0, list.length - 1);
});

const activeId = computed(() => {
  const it = flat.value[active.value];
  return it ? optionId(it) : undefined;
});

function optionId(it: PItem): string {
  // id должен быть валидным для aria-activedescendant
  return `fx-pal-opt-${flat.value.indexOf(it)}`;
}

function indexOf(it: PItem): number {
  return flat.value.indexOf(it);
}

// --- Действия ----------------------------------------------------------

async function doCheckout(name: string) {
  try {
    await checkout(name);
    // Как App.onBranchCheckedOut: сброс выбора → refresh выберет HEAD новой ветки.
    selectedCommit.value = null;
    emit("action", "refresh");
  } catch (e) {
    logError(`Checkout failed: ${e}`);
  }
}

function selectCommit(oid: string) {
  // CommitGraph сам прокручивает к .graph-row.selected (watch selectedCommit).
  selectedCommit.value = oid;
}

async function selectFile(path: string, staged: boolean) {
  // Файлы рабочей копии видны только в режиме Working Tree — переключаемся
  // так же, как клик по WT-строке графа. Watch в FileList сбросит выбор файла,
  // поэтому выбираем файл после flush.
  if (selectedCommit.value && selectedCommit.value !== "__worktree__") {
    selectedCommit.value = "__worktree__";
    await nextTick();
  }
  closeLog();
  selectedPaths.value = [path];
  selectedFile.value = path;
  emit("fileSelected", path);
  try {
    await diffFile(path, staged);
  } catch (e) {
    logError(`Diff failed: ${e}`);
  }
}

function runItem(it: PItem | undefined) {
  if (!it) return;
  close();
  void it.run();
}

// --- Открытие/закрытие --------------------------------------------------

function isModalOpen(): boolean {
  return !!document.querySelector(".modal-overlay, .fc-overlay");
}

function openPalette() {
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  raw.value = "";
  active.value = 0;
  emit("update:open", true);
}

function close() {
  emit("update:open", false);
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      if (!returnFocus) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      await nextTick();
      inputEl.value?.focus();
    } else {
      const el = returnFocus;
      returnFocus = null;
      if (el && el.isConnected && el !== document.body) el.focus({ preventScroll: true });
    }
  },
);

function isPaletteHotkey(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyP";
}

// Ctrl+P — открыть/закрыть палитру (обычная bubble-фаза: App в раскладке Focus
// Ctrl+P не обрабатывает, Alt+P по-прежнему открывает параметры). Esc здесь —
// на случай, если фокус ушёл из палитры; изнутри палитры Esc и Ctrl+P
// обрабатывает onKeydown (он останавливает всплытие).
function onWindowKeydown(e: KeyboardEvent) {
  if (activeMail.value || mailDialog.value) return;
  if (props.open) {
    if ((e.key === "Escape" || isPaletteHotkey(e)) && !isModalOpen()) {
      e.preventDefault();
      close();
    }
    return;
  }
  if (!isPaletteHotkey(e)) return;
  e.preventDefault(); // не печать браузера
  if (isModalOpen() || authPrompt.value) return;
  openPalette();
}

onMounted(() => window.addEventListener("keydown", onWindowKeydown));
onUnmounted(() => window.removeEventListener("keydown", onWindowKeydown));

defineExpose({ openPalette });

// --- Клавиатура внутри палитры ------------------------------------------

function setScope(id: PaletteScope) {
  const { query } = parsed.value;
  raw.value = id === "all" ? query : `${SCOPE_PREFIX[id]}${query}`;
  inputEl.value?.focus();
}

function cycleScope(dir: 1 | -1) {
  const i = SCOPES.findIndex((s) => s.id === parsed.value.scope);
  const next = SCOPES[(i + dir + SCOPES.length) % SCOPES.length];
  setScope(next.id);
}

function move(delta: number) {
  const n = flat.value.length;
  if (!n) return;
  active.value = (active.value + delta + n) % n;
  void nextTick(() => {
    listEl.value
      ?.querySelector<HTMLElement>(`[data-idx="${active.value}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
}

function onKeydown(e: KeyboardEvent) {
  // Глобальные горячие клавиши App (Ctrl+T, Ctrl+K, F7…) не должны
  // срабатывать под палитрой.
  e.stopPropagation();
  if (isPaletteHotkey(e)) {
    e.preventDefault();
    close();
    return;
  }
  switch (e.key) {
    case "ArrowDown":
      e.preventDefault();
      move(1);
      break;
    case "ArrowUp":
      e.preventDefault();
      move(-1);
      break;
    case "PageDown":
      e.preventDefault();
      move(8);
      break;
    case "PageUp":
      e.preventDefault();
      move(-8);
      break;
    case "Enter":
      e.preventDefault();
      runItem(flat.value[active.value]);
      break;
    case "Tab":
      // Фокус-ловушка: Tab переключает область поиска.
      e.preventDefault();
      cycleScope(e.shiftKey ? -1 : 1);
      break;
    case "Escape":
      e.preventDefault();
      close();
      break;
  }
}

// Клик по пунктам/областям не уводит фокус из поля ввода.
function onPalMousedown(e: MouseEvent) {
  const el = e.target as HTMLElement | null;
  if (!el?.closest("input")) e.preventDefault();
}

function onHover(it: PItem) {
  const i = indexOf(it);
  if (i !== -1) active.value = i;
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fx-pal-wrap" @keydown="onKeydown">
      <div class="pal-scrim" @mousedown.prevent="close" />
      <div
        class="pal"
        role="dialog"
        aria-modal="true"
        :aria-label="t.palette.label"
        @mousedown="onPalMousedown"
      >
        <div class="pal-in">
          <FxIcon name="search" :size="18" />
          <input
            ref="inputEl"
            v-model="raw"
            :placeholder="t.palette.placeholder"
            autocomplete="off"
            spellcheck="false"
            role="combobox"
            aria-autocomplete="list"
            aria-controls="fx-pal-list"
            aria-expanded="true"
            :aria-activedescendant="activeId"
          />
          <kbd>Esc</kbd>
        </div>

        <div class="pal-scope" role="group">
          <button
            v-for="s in SCOPES"
            :key="s.id"
            type="button"
            class="pscope"
            :class="{ on: parsed.scope === s.id }"
            :aria-pressed="parsed.scope === s.id"
            tabindex="-1"
            @click="setScope(s.id)"
          >
            <b v-if="s.prefix">{{ s.prefix }}</b>{{ scopeTitle(s.id) }}
          </button>
        </div>

        <div id="fx-pal-list" ref="listEl" class="pal-list" role="listbox" :aria-label="t.palette.label">
          <template v-for="g in groups" :key="g.kind">
            <div class="pg" role="presentation">
              <span>{{ g.title }}</span>
              <span>{{ g.items.length < g.total ? `${g.items.length}/${g.total}` : g.total }}</span>
            </div>
            <div
              v-for="it in g.items"
              :id="optionId(it)"
              :key="it.id"
              class="pi"
              :class="{ on: indexOf(it) === active }"
              :data-idx="indexOf(it)"
              role="option"
              :aria-selected="indexOf(it) === active"
              @mousemove="onHover(it)"
              @click="runItem(it)"
            >
              <span class="pic"><FxIcon :name="it.icon" /></span>
              <span class="pl" :class="{ mono: it.mono }">
                <template v-for="(s, i) in it.label" :key="i"><mark v-if="s.hit">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template>
              </span>
              <span v-if="it.tag" class="ptag">{{ it.tag }}</span>
              <span class="ph">{{ it.hint }}</span>
              <span v-if="it.keys" class="kbds"><kbd v-for="k in it.keys" :key="k">{{ k }}</kbd></span>
              <span v-if="it.enter" class="enter">↵ {{ it.enter }}</span>
            </div>
          </template>
          <div v-if="!flat.length" class="pal-empty">
            {{ !repoPath && parsed.scope !== 'action' && parsed.scope !== 'all' ? t.palette.noRepo : t.palette.empty }}
          </div>
        </div>

        <div class="pal-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> {{ t.palette.footNav }}</span>
          <span><kbd>↵</kbd> {{ t.palette.footRun }}</span>
          <span><kbd>Tab</kbd> {{ t.palette.footScope }}</span>
          <span><kbd>Esc</kbd> {{ t.palette.footClose }}</span>
          <span class="grow" />
          <span class="pref"><b>&gt;</b> <b>@</b> <b>#</b> <b>/</b></span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.fx-pal-wrap {
  position: fixed;
  inset: 0;
  /* Ниже модалок (.modal-overlay z 100): запрос логина поверх палитры */
  z-index: 95;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 13vh 16px 16px;
  font-family: var(--font-sans);
}
.pal-scrim {
  position: absolute;
  inset: 0;
  background: var(--fx-scrim);
  backdrop-filter: blur(2px);
  animation: fx-fade 0.16s;
}
.pal {
  position: relative;
  width: min(640px, 100%);
  max-height: calc(100vh - 13vh - 32px);
  display: flex;
  flex-direction: column;
  background: var(--fx-elev);
  border: 1px solid var(--border);
  border-radius: var(--fx-radius-xl, 14px);
  box-shadow: var(--fx-shadow);
  overflow: hidden;
  transform-origin: 50% 0;
  animation: fx-pin 0.18s var(--fx-ease);
}
@keyframes fx-fade {
  from { opacity: 0; }
}
@keyframes fx-pin {
  from { opacity: 0; transform: scale(0.97) translateY(-6px); }
}

.pal-in {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-muted);
  flex: none;
}
.pal-in input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: none;
  box-shadow: none;
  color: var(--text-primary);
  font: 15px var(--font-sans);
  outline: none;
}
.pal-in input:focus {
  box-shadow: none;
  border: 0;
}
.pal-in input::placeholder {
  color: var(--text-muted);
}

.pal-scope {
  display: flex;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
  flex: none;
}
.pscope {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 9px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: none;
  color: var(--text-muted);
  font: 500 11.5px var(--font-sans);
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s, background 0.12s;
}
.pscope b {
  font: 500 11px var(--font-mono);
  color: inherit;
  opacity: 0.8;
}
.pscope:hover {
  color: var(--text-primary);
}
.pscope.on {
  color: var(--fx-accent-hi);
  border-color: var(--fx-accent-line);
  background: var(--fx-accent-soft);
}

.pal-list {
  flex: 1 1 auto;
  min-height: 0;
  max-height: min(420px, 52vh);
  overflow: auto;
  padding: 4px 6px 8px;
  scroll-padding: 8px;
}
.pg {
  display: flex;
  justify-content: space-between;
  padding: 10px 10px 4px;
  font-size: 10.5px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--text-muted);
}
.pg span:last-child {
  font: 500 10.5px var(--font-mono);
  letter-spacing: 0;
}
.pi {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 13px;
}
.pic {
  display: grid;
  place-items: center;
  color: var(--text-muted);
}
.pi.on {
  background: var(--fx-accent-soft);
  color: var(--text-primary);
}
.pi.on .pic {
  color: var(--fx-accent-hi);
}
.pl {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 64%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}
.pl.mono {
  font: 12.5px var(--font-mono);
}
.pl mark {
  background: none;
  color: var(--fx-accent-hi);
  font-weight: 600;
}
.ptag {
  flex: none;
  height: 18px;
  padding: 0 6px;
  border-radius: 9px;
  font: 500 10.5px/18px var(--font-sans);
  background: var(--fx-accent-soft);
  color: var(--fx-accent-hi);
}
.ph {
  flex: 1;
  min-width: 0;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.kbds {
  display: inline-flex;
  gap: 3px;
  flex: none;
}
.enter {
  flex: none;
  opacity: 0;
  color: var(--fx-accent-hi);
  font-size: 11px;
  white-space: nowrap;
  transition: opacity 0.1s;
}
.pi.on .enter {
  opacity: 1;
}
.pal-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--text-muted);
}

.pal-foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  color: var(--text-muted);
  font-size: 11.5px;
  background: var(--fx-raised);
  flex-wrap: wrap;
  flex: none;
}
.pal-foot > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.pal-foot .grow {
  flex: 1;
}
.pal-foot .pref b {
  font: 500 11px var(--font-mono);
  color: var(--text-secondary);
}

kbd {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  font: 500 10.5px/1 var(--font-mono);
  color: var(--text-muted);
  background: var(--fx-raised);
  border: 1px solid var(--border);
  border-bottom-width: 2px;
  border-radius: 4px;
  white-space: nowrap;
}

@media (max-width: 760px) {
  .fx-pal-wrap {
    padding-top: 16px;
  }
  .enter,
  .kbds {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .pal,
  .pal-scrim {
    animation: none;
  }
}
</style>
