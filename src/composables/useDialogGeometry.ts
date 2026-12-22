import { ref, onMounted, onUnmounted } from "vue";

interface Geom {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const resizeDirs = ["e", "s", "se", "n", "w", "ne", "nw", "sw"] as const;
type ResizeDir = typeof resizeDirs[number];

export function useDialogGeometry(key: string, { minWidth = 480, maxWidth = 1200, maxHeight = 800, fraction = 0.85 } = {}) {
  function loadGeom(): Geom {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const g = JSON.parse(raw);
        if (typeof g.x === "number" && typeof g.y === "number" && typeof g.w === "number" && typeof g.h === "number") {
          return clampGeom(g);
        }
      }
    } catch { /* ignore */ }
    const w = Math.min(maxWidth, Math.round(window.innerWidth * fraction));
    const h = Math.min(maxHeight, Math.round(window.innerHeight * fraction));
    return {
      x: Math.round((window.innerWidth - w) / 2),
      y: Math.round((window.innerHeight - h) / 2),
      w,
      h,
    };
  }

  function clampGeom(g: Geom): Geom {
    const w = Math.min(window.innerWidth, Math.max(minWidth, g.w));
    const h = Math.min(window.innerHeight, Math.max(320, g.h));
    const x = Math.max(0, Math.min(g.x, window.innerWidth - w));
    const y = Math.max(0, Math.min(g.y, window.innerHeight - h));
    return { x, y, w, h };
  }

  const geom = ref<Geom>(loadGeom());

  function saveGeom() {
    try { localStorage.setItem(key, JSON.stringify(geom.value)); } catch { /* unavailable */ }
  }

  // Drag
  let dragStart: { x: number; y: number; gx: number; gy: number } | null = null;
  function onTitleMouseDown(e: MouseEvent) {
    if ((e.target as HTMLElement).closest("button, input, select, a")) return;
    dragStart = { x: e.clientX, y: e.clientY, gx: geom.value.x, gy: geom.value.y };
    document.addEventListener("mousemove", onDragMove);
    document.addEventListener("mouseup", onDragEnd);
    e.preventDefault();
  }
  function onDragMove(e: MouseEvent) {
    if (!dragStart) return;
    const nx = dragStart.gx + (e.clientX - dragStart.x);
    const ny = dragStart.gy + (e.clientY - dragStart.y);
    geom.value = clampGeom({ ...geom.value, x: nx, y: ny });
  }
  function onDragEnd() {
    dragStart = null;
    document.removeEventListener("mousemove", onDragMove);
    document.removeEventListener("mouseup", onDragEnd);
    saveGeom();
  }

  // Resize (multiple edges)
  let resizeStart: { x: number; y: number; g: Geom; dir: ResizeDir } | null = null;
  function onResizeStart(e: MouseEvent, dir: ResizeDir) {
    resizeStart = { x: e.clientX, y: e.clientY, g: { ...geom.value }, dir };
    document.addEventListener("mousemove", onResizeMove);
    document.addEventListener("mouseup", onResizeEnd);
    e.preventDefault();
    e.stopPropagation();
  }
  function onResizeMove(e: MouseEvent) {
    if (!resizeStart) return;
    const dx = e.clientX - resizeStart.x;
    const dy = e.clientY - resizeStart.y;
    let { x, y, w, h } = resizeStart.g;
    if (resizeStart.dir.includes("e")) w = resizeStart.g.w + dx;
    if (resizeStart.dir.includes("s")) h = resizeStart.g.h + dy;
    if (resizeStart.dir.includes("w")) {
      w = resizeStart.g.w - dx;
      x = resizeStart.g.x + dx;
    }
    if (resizeStart.dir.includes("n")) {
      h = resizeStart.g.h - dy;
      y = resizeStart.g.y + dy;
    }
    geom.value = clampGeom({ x, y, w, h });
  }
  function onResizeEnd() {
    resizeStart = null;
    document.removeEventListener("mousemove", onResizeMove);
    document.removeEventListener("mouseup", onResizeEnd);
    saveGeom();
  }

  function onWindowResize() {
    geom.value = clampGeom(geom.value);
  }
  onMounted(() => {
    window.addEventListener("resize", onWindowResize);
  });
  onUnmounted(() => {
    window.removeEventListener("resize", onWindowResize);
    document.removeEventListener("mousemove", onDragMove);
    document.removeEventListener("mouseup", onDragEnd);
    document.removeEventListener("mousemove", onResizeMove);
    document.removeEventListener("mouseup", onResizeEnd);
  });

  return { geom, onTitleMouseDown, onResizeStart };
}
