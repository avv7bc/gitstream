import { reactive } from "vue";

// Общая логика drag-resize ручек для раскладок скинов.
// Каждая раскладка заводит свой набор размеров под своим ключом localStorage,
// чтобы размеры панелей одного скина не ломали раскладку другого.

export interface PanelSizeSpec {
  /** Начальный размер в px; null — «как получится» (flex), до первого drag. */
  initial: number | null;
  min: number;
  /** x — ширина (тянем по горизонтали), y — высота. */
  axis: "x" | "y";
  /** Панель справа/снизу от ручки: размер растёт при движении влево/вверх. */
  invert?: boolean;
}

function load(key: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const v = JSON.parse(raw);
      if (v && typeof v === "object") return v as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  return {};
}

export function usePanelResize<K extends string>(storageKey: string, specs: Record<K, PanelSizeSpec>) {
  const saved = load(storageKey);
  const values = reactive({}) as Record<K, number | null>;
  for (const k of Object.keys(specs) as K[]) {
    const v = saved[k];
    values[k] = typeof v === "number" && Number.isFinite(v) ? v : specs[k].initial;
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(values));
    } catch {
      /* ignore */
    }
  }

  let dragging: K | null = null;
  let startPos = 0;
  let startSize = 0;

  function onMove(e: MouseEvent) {
    if (!dragging) return;
    const spec = specs[dragging];
    const pos = spec.axis === "x" ? e.clientX : e.clientY;
    const delta = spec.invert ? startPos - pos : pos - startPos;
    values[dragging] = Math.max(spec.min, startSize + delta);
  }

  function onUp() {
    dragging = null;
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    save();
  }

  /**
   * Начать drag. `el` — элемент, чей текущий размер берётся, если значение
   * ещё не задано (null): панель до первого drag живёт по flex.
   */
  function start(e: MouseEvent, key: K, el?: HTMLElement | null) {
    const spec = specs[key];
    dragging = key;
    startPos = spec.axis === "x" ? e.clientX : e.clientY;
    const current = values[key];
    startSize =
      current ?? (el ? (spec.axis === "x" ? el.offsetWidth : el.offsetHeight) : spec.min);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = spec.axis === "x" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
  }

  /** CSS-размер в px (для width/height), пусто, если значение не задано. */
  function px(key: K): string | undefined {
    const v = values[key];
    return v == null ? undefined : `${v}px`;
  }

  /** Стиль flex-панели: фиксированная высота после drag, иначе flex. */
  function flexBox(key: K): Record<string, string> {
    const v = values[key];
    if (v == null) return {};
    return specs[key].axis === "x"
      ? { flex: "none", width: `${v}px` }
      : { flex: "none", height: `${v}px` };
  }

  return reactive({ values, start, px, flexBox, save });
}
