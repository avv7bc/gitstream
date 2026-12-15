// Геометрия графа-«реки» скина Riverline.
//
// Данные — те же, что у вертикального CommitGraph: список коммитов из useLog
// с уже посчитанными в Rust (`assign_lanes`) колонками и линиями. Линии
// у каждого коммита локальны для его строки, поэтому граф просто
// поворачивается: строка лога → ячейка по оси X (новые справа), колонка
// lane → «течение» по оси Y. Верх строки (сторона более новых коммитов)
// становится правым краем ячейки, низ (сторона старых) — левым.

import type { CommitInfo, GraphLine, RefLabel } from "@/types";

/** Шаг между коммитами по X. */
export const STEP = 46;
/** Расстояние между течениями (lane) по Y. */
export const LANE_GAP = 26;
export const PAD_L = 36;
export const PAD_R = 96;
/** Кап видимых течений — как MAX_VISIBLE_LANES в CommitGraph. */
export const MAX_LANES = 10;
/** Высота строки подписей-refs над рекой. */
export const BADGE_ROW_H = 21;
export const BADGE_ROWS = 4;
/** id рабочей копии — то же значение, что selectedCommit в useLog/CommitGraph. */
export const WT_ID = "__worktree__";

export interface RiverNode {
  /** oid коммита или WT_ID. */
  id: string;
  /** null у рабочей копии. */
  commit: CommitInfo | null;
  /** Позиция по X слева направо: 0 — самый старый загруженный. */
  slot: number;
  /** Колонка (lane) с капом MAX_LANES. */
  col: number;
  clipped: boolean;
  /** Первая строка лога (как topRow в CommitGraph: линии вверх не рисуем). */
  topRow: boolean;
  /** Сразу «над» коммитом (правее) стоит рабочая копия. */
  wtAbove: boolean;
}

export interface RiverModel {
  /** Узлы в порядке slot: старые → новые. */
  nodes: RiverNode[];
  /** Индекс рабочей копии в nodes, -1 — её нет. */
  wtIndex: number;
  /** Колонки, которые проходят сквозь ячейку рабочей копии насквозь. */
  wtThrough: number[];
  /** Максимальная колонка среди загруженных коммитов (без капа). */
  maxCol: number;
}

export function clampCol(c: number): number {
  return Math.min(c, MAX_LANES);
}

/** Индекс HEAD в логе: коммит с ref-ом текущей ветки (как headIdx в CommitGraph). */
export function headIndex(commits: readonly CommitInfo[]): number {
  return commits.findIndex((c) => c.refs.some((r) => r.kind === "current-branch"));
}

/**
 * Строит узлы реки. Рабочая копия (если показывается) встаёт туда же, где её
 * рисует CommitGraph: прямо перед HEAD (или в самом начале лога, если HEAD
 * не найден — detached и т.п.).
 */
export function buildRiver(commits: readonly CommitInfo[], showWt: boolean): RiverModel {
  const hi = headIndex(commits);
  const wtPos = showWt && commits.length > 0 ? Math.max(hi, 0) : -1;
  const list: RiverNode[] = [];
  let maxCol = 0;
  commits.forEach((c, i) => {
    if (i === wtPos) {
      list.push({
        id: WT_ID,
        commit: null,
        slot: 0,
        col: clampCol(c.column),
        clipped: c.column > MAX_LANES,
        topRow: false,
        wtAbove: false,
      });
    }
    if (c.column > maxCol) maxCol = c.column;
    for (const l of c.lines) {
      if (l.from_column > maxCol) maxCol = l.from_column;
      if (l.to_column > maxCol) maxCol = l.to_column;
    }
    list.push({
      id: c.oid,
      commit: c,
      slot: 0,
      col: clampCol(c.column),
      clipped: c.column > MAX_LANES,
      topRow: i === 0,
      wtAbove: i === wtPos,
    });
  });
  if (showWt && commits.length === 0) {
    list.push({ id: WT_ID, commit: null, slot: 0, col: 0, clipped: false, topRow: false, wtAbove: false });
  }
  // Лог идёт «новые сверху» — по оси X разворачиваем.
  list.reverse();
  list.forEach((n, i) => (n.slot = i));
  const wtIndex = list.findIndex((n) => n.id === WT_ID);

  // Течения, активные над HEAD, проходят сквозь ячейку рабочей копии
  // (аналог wtInlineLines в CommitGraph).
  const wtThrough: number[] = [];
  if (wtPos > 0) {
    const next = commits[wtPos];
    const seen = new Set<number>();
    for (const ln of next.lines) {
      if (ln.style === "straight" || ln.style === "merge-left" || ln.style === "merge-right") {
        seen.add(ln.from_column);
      }
    }
    wtThrough.push(...[...seen].sort((a, b) => a - b));
  }
  return { nodes: list, wtIndex, wtThrough, maxCol };
}

/** Центр ячейки узла по X. */
export function nodeX(slot: number): number {
  return PAD_L + slot * STEP + STEP / 2;
}

export function laneY(col: number, laneTop: number): number {
  return laneTop + clampCol(col) * LANE_GAP;
}

export function totalWidth(count: number): number {
  return PAD_L + count * STEP + PAD_R;
}

/**
 * Путь одной линии строки лога, повёрнутый горизонтально. Повторяет
 * linePath() из CommitGraph: в вертикали строка — [0, ROW] сверху вниз,
 * узел посередине; здесь «верх» — правый край ячейки, «низ» — левый.
 */
export function lanePath(l: GraphLine, cx: number, laneTop: number, topRow: boolean): string {
  const y1 = laneY(l.from_column, laneTop);
  const y2 = laneY(l.to_column, laneTop);
  const right = cx + STEP / 2;
  const left = cx - STEP / 2;
  switch (l.style) {
    case "straight":
      return `M ${topRow ? cx : right} ${y1} L ${left} ${y1}`;
    case "tip":
      return `M ${cx} ${y1} L ${left} ${y1}`;
    case "fork": {
      // От узла к более старому (левому) краю — плавная S-кривая.
      const q = (cx + left) / 2;
      return `M ${cx} ${y1} C ${q} ${y1} ${q} ${y2} ${left} ${y2}`;
    }
    default: {
      if (topRow) return "";
      // merge-left / merge-right: течение справа вливается в узел.
      const q = (right + cx) / 2;
      return `M ${right} ${y1} C ${q} ${y1} ${q} ${y2} ${cx} ${y2}`;
    }
  }
}

/** Линия идёт от незапушенного коммита к его родителю — красим её «кораллом». */
export function isUnpushedLine(l: GraphLine, c: CommitInfo): boolean {
  return (
    c.unpushed &&
    l.from_column === c.column &&
    (l.style === "straight" || l.style === "tip" || l.style === "fork")
  );
}

// ---------- Подписи refs ----------

const REF_PRIORITY: Record<RefLabel["kind"], number> = {
  "current-branch": 0,
  head: 1,
  "local-branch": 2,
  tag: 3,
  "remote-branch": 4,
  stash: 5,
};

export function sortRefs(refs: readonly RefLabel[]): RefLabel[] {
  return [...refs].sort((a, b) => REF_PRIORITY[a.kind] - REF_PRIORITY[b.kind]);
}

/** ahead/behind текущей ветки — дописываются к подписи HEAD (↑2 ↓1). */
export interface HeadSync {
  ahead: number;
  behind: number;
}

export function refText(r: RefLabel, sync?: HeadSync | null): string {
  if (r.kind !== "current-branch") return r.name;
  let s = `HEAD → ${r.name}`;
  if (sync?.ahead) s += ` ↑${sync.ahead}`;
  if (sync?.behind) s += ` ↓${sync.behind}`;
  return s;
}

/** Ширина подписи: моноширинный шрифт 10.5px ≈ 6.4px на символ + поля. */
export function badgeWidth(text: string): number {
  return Math.round(text.length * 6.4 + 16);
}

export interface BadgePlacement {
  key: string;
  nodeId: string;
  /** Центр подписи по X (= центр узла). */
  x: number;
  w: number;
  /** Ряд: 0 — ближайший к реке. */
  row: number;
  text: string;
  kind: RefLabel["kind"] | "more";
}

/**
 * Жадная раскладка подписей по рядам над рекой: слева направо, каждая
 * подпись — в самый нижний ряд, где она не налезает на соседей; подписи
 * одного коммита стопкой вверх. Не влезло — в счётчик «+N» (полный список
 * refs виден в карточке при наведении).
 */
export function placeBadges(
  nodes: readonly RiverNode[],
  rows = BADGE_ROWS,
  headSync: HeadSync | null = null,
): BadgePlacement[] {
  const out: BadgePlacement[] = [];
  const rowEnd: number[] = new Array(rows).fill(-Infinity);
  const GAP = 5;
  const fits = (row: number, l: number) => rowEnd[row] + GAP <= l;
  for (const n of nodes) {
    const c = n.commit;
    if (!c || c.refs.length === 0) continue;
    const x = nodeX(n.slot);
    const refs = sortRefs(c.refs);
    let minRow = 0;
    let hidden = 0;
    let last: BadgePlacement | null = null;
    for (const r of refs) {
      const text = refText(r, headSync);
      const w = badgeWidth(text);
      const l = x - w / 2;
      let row = -1;
      for (let k = minRow; k < rows; k++) {
        if (fits(k, l)) {
          row = k;
          break;
        }
      }
      if (row < 0) {
        hidden++;
        continue;
      }
      rowEnd[row] = x + w / 2;
      last = { key: `${n.id}:${r.kind}:${r.name}`, nodeId: n.id, x, w, row, text, kind: r.kind };
      out.push(last);
      minRow = row + 1;
    }
    if (hidden > 0 && last) {
      // «+N» — маленький счётчик справа от верхней подписи. Узлы идут слева
      // направо, поэтому правее последней подписи ряд ещё свободен.
      const text = `+${hidden}`;
      const w = badgeWidth(text);
      const cxMore = last.x + last.w / 2 + 3 + w / 2;
      rowEnd[last.row] = cxMore + w / 2;
      out.push({ key: `${n.id}:more`, nodeId: n.id, x: cxMore, w, row: last.row, text, kind: "more" });
    }
  }
  return out;
}

// ---------- Ось времени ----------

const DAY = 86_400_000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Сколько календарных дней назад (0 — сегодня). */
export function daysAgo(ms: number, now: number): number {
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(ms)) / DAY));
}

export type Lang = "ru" | "en";

function ruPlural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

/**
 * Относительная «корзина» даты для подписей оси: сегодня, вчера, N дней,
 * N недель, N месяцев, N лет. Ключ одинаков для дат одной корзины.
 */
export function relBucket(ms: number, now: number, lang: Lang): { key: string; label: string } {
  const d = daysAgo(ms, now);
  const ru = lang === "ru";
  if (d === 0) return { key: "d0", label: ru ? "сегодня" : "today" };
  if (d === 1) return { key: "d1", label: ru ? "вчера" : "yesterday" };
  if (d < 7) return { key: `d${d}`, label: ru ? `${d} ${ruPlural(d, "день", "дня", "дней")}` : `${d} days` };
  if (d < 30) {
    const w = Math.floor(d / 7);
    return { key: `w${w}`, label: ru ? `${w} нед.` : `${w} wk` };
  }
  if (d < 365) {
    const m = Math.max(1, Math.floor(d / 30));
    return { key: `m${m}`, label: ru ? `${m} мес.` : `${m} mo` };
  }
  const y = Math.floor(d / 365);
  return { key: `y${y}`, label: ru ? `${y} ${ruPlural(y, "год", "года", "лет")}` : `${y} yr` };
}

export interface AxisTick {
  x: number;
  label: string;
  today: boolean;
}

export interface AxisModel {
  ticks: AxisTick[];
  /** X «разрывов» оси — между соседними коммитами больше недели. */
  gaps: number[];
  /** Левая граница зоны «сегодня» (null — сегодняшних коммитов нет). */
  todayX: number | null;
}

/** Время узла в мс (рабочая копия — «сейчас»). */
export function nodeTime(n: RiverNode, now: number): number {
  if (!n.commit) return now;
  const t = Date.parse(n.commit.date);
  return Number.isFinite(t) ? t : now;
}

/**
 * Подписи оси: метка там, где меняется относительная корзина даты (слева
 * направо, со сжатием — промежутки без коммитов не занимают места, а
 * большие разрывы помечаются «волной» на оси). Метки не ближе minGap px.
 */
export function buildAxis(nodes: readonly RiverNode[], now: number, lang: Lang, minGap = 64): AxisModel {
  const ticks: AxisTick[] = [];
  const gaps: number[] = [];
  let todayX: number | null = null;
  let prevKey = "";
  let prevT = 0;
  let lastTickX = -Infinity;
  let lastGapX = -Infinity;
  nodes.forEach((n, i) => {
    const t = nodeTime(n, now);
    const x = nodeX(n.slot);
    const b = relBucket(t, now, lang);
    if (b.key === "d0" && todayX === null) todayX = x - STEP / 2;
    if (i > 0 && Math.abs(t - prevT) > 7 * DAY && x - STEP / 2 - lastGapX > 30) {
      gaps.push(x - STEP / 2);
      lastGapX = x - STEP / 2;
    }
    if (b.key !== prevKey) {
      const tick = { x, label: b.label, today: b.key === "d0" };
      if (x - lastTickX >= minGap) {
        ticks.push(tick);
        lastTickX = x;
      } else if (tick.today && ticks.length) {
        // «Сегодня» важнее соседней метки — заменяем её.
        ticks[ticks.length - 1] = tick;
        lastTickX = x;
      }
      prevKey = b.key;
    }
    prevT = t;
  });
  return { ticks, gaps, todayX };
}

// ---------- Мини-карта ----------

export interface MiniPath {
  key: string;
  d: string;
  /** Индекс цвета lane или особый цвет. */
  color: number | "unpushed" | "wt";
}

/** Сколько узлов мини-карта рисует без прореживания. */
export const MINI_MAX_NODES = 2000;

/** Концы линии строки лога (как в lanePath, но без кривых); null — линии нет. */
export function laneEnds(
  l: GraphLine,
  cx: number,
  laneTop: number,
  topRow: boolean,
): [number, number, number, number] | null {
  const y1 = laneY(l.from_column, laneTop);
  const y2 = laneY(l.to_column, laneTop);
  const right = cx + STEP / 2;
  const left = cx - STEP / 2;
  switch (l.style) {
    case "straight":
      return [topRow ? cx : right, y1, left, y1];
    case "tip":
      return [cx, y1, left, y1];
    case "fork":
      return [cx, y1, left, y2];
    default:
      return topRow ? null : [right, y1, cx, y2];
  }
}

/**
 * Упрощённые линии всей загруженной истории для мини-карты: прямые отрезки
 * вместо кривых, по одному path на цвет. При числе узлов больше `maxNodes`
 * концы отрезков округляются к сетке из ⌈N/maxNodes⌉ ячеек и дубли
 * отбрасываются: общие концы соседних отрезков округляются одинаково, поэтому
 * течения остаются непрерывными, а число отрезков — O(maxNodes × течений).
 */
export function buildMiniPaths(model: RiverModel, laneTop: number, maxNodes = MINI_MAX_NODES): MiniPath[] {
  const bucket = model.nodes.length > maxNodes ? STEP * Math.ceil(model.nodes.length / maxNodes) : 0;
  const q = (x: number) => (bucket ? Math.round(x / bucket) * bucket : x);
  const byColor = new Map<string, { color: MiniPath["color"]; parts: string[]; seen: Set<string> }>();
  const push = (key: string, color: MiniPath["color"], x1: number, y1: number, x2: number, y2: number) => {
    const a = q(x1);
    const b = q(x2);
    if (bucket && a === b && y1 === y2) return; // отрезок схлопнулся в точку
    let e = byColor.get(key);
    if (!e) {
      e = { color, parts: [], seen: new Set() };
      byColor.set(key, e);
    }
    const seg = y1 === y2 ? `M${a} ${y1}H${b}` : `M${a} ${y1}L${b} ${y2}`;
    if (bucket) {
      if (e.seen.has(seg)) return;
      e.seen.add(seg);
    }
    e.parts.push(seg);
  };
  for (const n of model.nodes) {
    const cx = nodeX(n.slot);
    if (!n.commit) {
      const y = laneY(n.col, laneTop);
      push("wt", "wt", cx - STEP, y, cx, y);
      continue;
    }
    for (const l of n.commit.lines) {
      const ends = laneEnds(l, cx, laneTop, n.topRow);
      if (!ends) continue;
      if (isUnpushedLine(l, n.commit)) push("u", "unpushed", ...ends);
      else push(`c${l.color % 6}`, l.color % 6, ...ends);
    }
  }
  return [...byColor.entries()].map(([key, v]) => ({ key, color: v.color, d: v.parts.join("") }));
}

// ---------- Ключ изменений ----------

/**
 * Дешёвый ключ содержимого лога для реки: поллинг App заменяет массив
 * коммитов каждую секунду, даже если ничего не поменялось. Геометрию
 * пересчитываем, только когда меняется ключ: порядок oid, refs, флаг
 * unpushed и колонки (линии однозначно следуют из порядка oid). FNV-1a, O(N).
 */
export function commitsKey(commits: readonly CommitInfo[]): string {
  let h = 0x811c9dc5;
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  for (const c of commits) {
    mix(c.oid);
    mix(c.unpushed ? "u" : "p");
    mix(String(c.column));
    mix(String(c.lines.length));
    for (const r of c.refs) {
      mix(r.kind);
      mix(r.name);
    }
    mix("|");
  }
  return `${commits.length}:${(h >>> 0).toString(36)}`;
}
