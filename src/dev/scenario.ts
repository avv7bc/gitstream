// Сценарии для скриншотов: `?act=<шаги через |>` или `?preset=<имя>`.
// Шаги выполняются через DOM (без правки компонентов):
//   wait:<ms>              пауза
//   click:<css>            mousedown/mouseup/click по центру элемента
//   dblclick:<css>         двойной клик
//   ctx:<css>              contextmenu (правый клик)
//   hover:<css>            mouseover/mouseenter/mousemove
//   key:<ctrl+shift+k>     keydown/keyup на activeElement (всплывает до window)
//   type:<css>=<text>      фокус + value + input/change
//   mock:<flag>=<value>    флаг мока (pushReject=1)
// CSS-селектор может заканчиваться на `@<n>` — n-й (с 0) из найденных, и
// содержать `:has-text(<подстрока>)` — фильтр по textContent.
// Элемент ждётся до 4 с. По завершении: <html data-mock-act="done">.

export const PRESETS: Record<string, { act: string; desc: string }> = {
  home: {
    act: "wait:1200",
    desc: "Базовый экран: репозиторий gitstream открыт, выбран Working Tree",
  },
  commit: {
    act: "wait:1000|click:.graph-body .graph-row:not(.wt-row)@3|wait:700",
    desc: "Выбран коммит в графе (детали коммита + его файлы + diff первого файла)",
  },
  merge: {
    act: "wait:1000|click:.graph-body .graph-row:not(.wt-row):has-text(Merge branch)|wait:700",
    desc: "Выбран merge-коммит (видна боковая ветка в графе)",
  },
  "wt-file": {
    act: "wait:1000|click:.graph-body .graph-row.wt-row|wait:400|click:.file-list-body .file-item:has-text(useSync.ts)|wait:700",
    desc: "Working tree, выбран файл useSync.ts — diff виден",
  },
  "commit-dialog": {
    act: "wait:1000|key:ctrl+k|wait:500",
    desc: "Открыт диалог коммита (Ctrl+K)",
  },
  settings: {
    act: "wait:1000|key:alt+p|wait:600",
    desc: "Открыто окно параметров (Settings, Alt+P)",
  },
  "commit-menu": {
    act: "wait:1000|ctx:.graph-body .graph-row:not(.wt-row)@2|wait:400",
    desc: "Контекстное меню коммита в графе",
  },
  "branch-menu": {
    act: "wait:1000|ctx:.branch-panel .branch-item:has-text(feature/sync-assistant)|wait:400",
    desc: "Контекстное меню локальной ветки",
  },
  "sync-toast": {
    act: "mock:pushReject=1|wait:1000|key:alt+pageup|wait:3500",
    desc: "Push отклонён (non-fast-forward) → SyncToast с решениями",
  },
  "git-output": {
    act: "wait:1000|key:alt+pageup|wait:2200|key:ctrl+o|wait:500",
    desc: "Push (мок, ~1 с) и окно Git output с логом команд (Ctrl+O)",
  },
  "fetch-progress": {
    act: "wait:1000|key:alt+pagedown|wait:600",
    desc: "Диалог Pull (Alt+PageDown)",
  },
  stats: {
    act: "wait:1000|click:.toolbar-btn.icon-only[title='Repository Statistics']|wait:900",
    desc: "Окно статистики репозитория",
  },
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseSelector(raw: string): { css: string; index: number; text: string | null } {
  let css = raw.trim();
  let index = 0;
  let text: string | null = null;
  const at = /@(\d+)$/.exec(css);
  if (at) {
    index = Number(at[1]);
    css = css.slice(0, at.index);
  }
  const ht = /:has-text\(([^)]*)\)/.exec(css);
  if (ht) {
    text = ht[1].replace(/^['"]|['"]$/g, "");
    css = css.replace(ht[0], "");
  }
  return { css: css.trim() || "*", index, text };
}

async function find(raw: string, timeout = 4000): Promise<HTMLElement> {
  const { css, index, text } = parseSelector(raw);
  const deadline = Date.now() + timeout;
  for (;;) {
    let els = Array.from(document.querySelectorAll<HTMLElement>(css));
    if (text !== null) els = els.filter((e) => (e.textContent ?? "").includes(text));
    if (els[index]) return els[index];
    if (Date.now() > deadline) throw new Error(`element not found: ${raw}`);
    await sleep(50);
  }
}

function center(el: HTMLElement) {
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
  const r = el.getBoundingClientRect();
  return { clientX: r.left + Math.min(r.width / 2, 40), clientY: r.top + r.height / 2 };
}

function mouse(el: HTMLElement, type: string, extra: MouseEventInit = {}) {
  const init: MouseEventInit = { bubbles: true, cancelable: true, view: window, ...center(el), ...extra };
  const Ctor = type.startsWith("pointer") && "PointerEvent" in window ? PointerEvent : MouseEvent;
  el.dispatchEvent(new Ctor(type, init));
}

function click(el: HTMLElement, detail = 1) {
  mouse(el, "pointerdown", { button: 0, buttons: 1, detail });
  mouse(el, "mousedown", { button: 0, buttons: 1, detail });
  el.focus?.();
  mouse(el, "pointerup", { button: 0, detail });
  mouse(el, "mouseup", { button: 0, detail });
  mouse(el, "click", { button: 0, detail });
}

const KEY_NAMES: Record<string, { key: string; code: string }> = {
  esc: { key: "Escape", code: "Escape" },
  escape: { key: "Escape", code: "Escape" },
  enter: { key: "Enter", code: "Enter" },
  tab: { key: "Tab", code: "Tab" },
  space: { key: " ", code: "Space" },
  pageup: { key: "PageUp", code: "PageUp" },
  pagedown: { key: "PageDown", code: "PageDown" },
  up: { key: "ArrowUp", code: "ArrowUp" },
  down: { key: "ArrowDown", code: "ArrowDown" },
  left: { key: "ArrowLeft", code: "ArrowLeft" },
  right: { key: "ArrowRight", code: "ArrowRight" },
  home: { key: "Home", code: "Home" },
  end: { key: "End", code: "End" },
  delete: { key: "Delete", code: "Delete" },
  backspace: { key: "Backspace", code: "Backspace" },
};

function pressKey(combo: string) {
  const parts = combo.toLowerCase().split("+").map((s) => s.trim()).filter(Boolean);
  const name = parts.pop() ?? "";
  const mods = new Set(parts);
  let key: string;
  let code: string;
  if (KEY_NAMES[name]) ({ key, code } = KEY_NAMES[name]);
  else if (/^f\d{1,2}$/.test(name)) { key = name.toUpperCase(); code = key; }
  else if (/^[a-z]$/.test(name)) { key = mods.has("shift") ? name.toUpperCase() : name; code = `Key${name.toUpperCase()}`; }
  else if (/^\d$/.test(name)) { key = name; code = `Digit${name}`; }
  else { key = name; code = name; }
  const init: KeyboardEventInit = {
    key, code, bubbles: true, cancelable: true,
    ctrlKey: mods.has("ctrl"), shiftKey: mods.has("shift"), altKey: mods.has("alt"),
    metaKey: mods.has("meta") || mods.has("cmd"),
  };
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
}

async function runStep(step: string, flags: Record<string, boolean>) {
  const i = step.indexOf(":");
  const op = (i === -1 ? step : step.slice(0, i)).trim();
  const arg = i === -1 ? "" : step.slice(i + 1);
  switch (op) {
    case "wait": await sleep(Number(arg) || 0); return;
    case "click": click(await find(arg)); return;
    case "dblclick": {
      const el = await find(arg);
      click(el, 1);
      click(el, 2);
      mouse(el, "dblclick", { button: 0, detail: 2 });
      return;
    }
    case "ctx": {
      const el = await find(arg);
      mouse(el, "pointerdown", { button: 2, buttons: 2 });
      mouse(el, "mousedown", { button: 2, buttons: 2 });
      mouse(el, "mouseup", { button: 2 });
      mouse(el, "contextmenu", { button: 2 });
      return;
    }
    case "hover": {
      const el = await find(arg);
      for (const t of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) mouse(el, t);
      return;
    }
    case "key": pressKey(arg); return;
    case "type": {
      const eq = arg.indexOf("=");
      const el = (await find(eq === -1 ? arg : arg.slice(0, eq))) as HTMLInputElement;
      el.focus();
      el.value = eq === -1 ? "" : arg.slice(eq + 1);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    case "mock": {
      const [k, v] = arg.split("=");
      flags[k.trim()] = v === undefined || /^(1|true|yes|on)$/i.test(v.trim());
      return;
    }
    default:
      console.warn(`[mockTauri] unknown act step: ${step}`);
  }
}

export function resolveAct(params: URLSearchParams): string {
  const parts: string[] = [];
  const preset = params.get("preset");
  if (preset) {
    if (PRESETS[preset]) parts.push(PRESETS[preset].act);
    else console.warn(`[mockTauri] unknown preset: ${preset}`);
  }
  const act = params.get("act");
  if (act) parts.push(act);
  return parts.join("|");
}

export function startScenario(params: URLSearchParams, flags: object) {
  const act = resolveAct(params);
  const root = document.documentElement;
  if (!act) {
    root.dataset.mockAct = "none";
    return;
  }
  root.dataset.mockAct = "running";
  const steps = act.split("|").map((s) => s.trim()).filter(Boolean);
  const begin = async () => {
    for (const step of steps) {
      try {
        await runStep(step, flags as Record<string, boolean>);
      } catch (e) {
        console.error(`[mockTauri] act step failed: ${step}`, e);
        root.dataset.mockActError = `${step}: ${String(e)}`;
      }
    }
    root.dataset.mockAct = "done";
    console.info("[mockTauri] act done");
  };
  if (document.readyState === "complete") void begin();
  else window.addEventListener("load", () => void begin(), { once: true });
}
