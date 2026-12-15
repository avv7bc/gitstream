// Фаззи-поиск для командной палитры скина Focus.
// Совпадение — подпоследовательность символов запроса в тексте (без учёта
// регистра). Очки: подряд идущие символы, начала слов, точная подстрока.
// Позиции совпавших символов возвращаются для подсветки (без v-html).

export interface FuzzyResult {
  score: number;
  /** Индексы совпавших символов в исходном тексте (по возрастанию). */
  positions: number[];
}

export interface Segment {
  text: string;
  hit: boolean;
}

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1];
  const cur = text[i];
  if (/[\s/\\._\-:@#(){}[\],>]/.test(prev)) return true;
  // camelCase: строчная → заглавная
  return prev === prev.toLowerCase() && cur !== cur.toLowerCase();
}

/** null — нет совпадения. Пустой запрос совпадает со всем (score 0). */
export function fuzzyMatch(query: string, text: string): FuzzyResult | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, positions: [] };
  const t = text.toLowerCase();

  // Точная подстрока — лучший случай; бонус, если на границе слова.
  const sub = t.indexOf(q);
  if (sub !== -1) {
    const positions = Array.from({ length: q.length }, (_, k) => sub + k);
    let score = 100 + q.length * 4 - Math.min(sub, 30);
    if (isWordStart(text, sub)) score += 25;
    if (sub === 0) score += 15;
    return { score, positions };
  }

  // Подпоследовательность: жадно, но предпочитаем начала слов, если они
  // встречаются раньше следующего «обычного» совпадения не дальше 1 окна.
  const positions: number[] = [];
  let score = 0;
  let ti = 0;
  let prevPos = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    if (ch === " ") continue;
    let found = -1;
    let firstPlain = -1;
    for (let i = ti; i < t.length; i++) {
      if (t[i] !== ch) continue;
      if (i === prevPos + 1) { found = i; break; }
      if (isWordStart(text, i)) { found = i; break; }
      if (firstPlain === -1) firstPlain = i;
    }
    if (found === -1) found = firstPlain;
    if (found === -1) return null;
    score += 1;
    if (found === prevPos + 1) score += 5;
    if (isWordStart(text, found)) score += 4;
    score -= Math.min(found - ti, 6) * 0.3;
    positions.push(found);
    prevPos = found;
    ti = found + 1;
  }
  score -= Math.min(text.length, 80) * 0.05;
  return { score, positions };
}

/** Разбивает текст на сегменты «совпало / не совпало» для подсветки. */
export function toSegments(text: string, positions: number[]): Segment[] {
  if (!positions.length) return [{ text, hit: false }];
  const set = new Set(positions);
  const out: Segment[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else out.push({ text: text[i], hit });
  }
  return out;
}

export type PaletteScope = "all" | "action" | "branch" | "commit" | "file";

const PREFIX: Record<string, PaletteScope> = {
  ">": "action",
  "@": "branch",
  "#": "commit",
  "/": "file",
};

export const SCOPE_PREFIX: Record<Exclude<PaletteScope, "all">, string> = {
  action: ">",
  branch: "@",
  commit: "#",
  file: "/",
};

/** Разбор строки палитры: префикс-область + сам запрос. */
export function parseQuery(raw: string): { scope: PaletteScope; query: string } {
  const first = raw.charAt(0);
  const scope = PREFIX[first];
  if (scope) return { scope, query: raw.slice(1).trim() };
  return { scope: "all", query: raw.trim() };
}
