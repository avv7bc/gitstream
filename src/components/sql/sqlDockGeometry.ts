import type { Edge, Group, Node, Split } from "@/utils/sqlDock";
import { splitEdge } from "@/utils/sqlDock";

interface Rect { left: number; top: number; width: number; height: number }
const whole = { left: 0, top: 0, width: 100, height: 100 };

function divide(rect: Rect, axis: Split["axis"], ratio: number) {
  const size = axis === "x" ? "width" : "height";
  const start = axis === "x" ? "left" : "top";
  const first = rect[size] * ratio;
  return [
    { ...rect, [size]: first },
    { ...rect, [start]: rect[start] + first, [size]: rect[size] - first },
  ];
}

// Плоский список оставляет редакторы в DOM при перестройке дерева и сохраняет историю CodeMirror.
export function project(root: Node | null) {
  const leaves: { group: Group; rect: Rect }[] = [];
  const sashes: { node: Split; rect: Rect; line: Rect }[] = [];
  function visit(node: Node, rect: Rect) {
    if ("tabs" in node) {
      leaves.push({ group: node, rect });
      return;
    }
    const [a, b] = divide(rect, node.axis, node.ratio);
    sashes.push({ node, rect, line: { ...b, [node.axis === "x" ? "width" : "height"]: 0 } });
    visit(node.first, a);
    visit(node.second, b);
  }
  if (root) visit(root, whole);
  const panels = leaves.flatMap(({ group, rect }) => group.tabs.map(id => ({ id, group, rect })));
  return { leaves, panels, sashes };
}

export function position(rect: Rect, unit = "%") {
  return { left: rect.left + unit, top: rect.top + unit, width: rect.width + unit, height: rect.height + unit };
}

export interface Drop {
  target: string;
  edge: Edge;
  index?: number;
  preview: Rect;
}

export function destination(x: number, y: number): Drop | null {
  const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-sql-group]");
  if (!hit) return null;
  const target = hit.dataset.sqlGroup!;
  const strip = hit.querySelector<HTMLElement>(".sql-dock-strip");
  if (strip) {
    const rect = strip.getBoundingClientRect();
    const tabs = Array.from(strip.querySelectorAll(".sql-tab"), el => el.getBoundingClientRect());
    if (x < rect.left + 18) strip.scrollLeft -= 16;
    if (x > rect.right - 18) strip.scrollLeft += 16;
    const at = tabs.findIndex(tab => x < tab.left + tab.width / 2);
    const line = at < 0 ? tabs[tabs.length - 1].right : tabs[at].left;
    return {
      target, edge: "center", index: at < 0 ? tabs.length : at,
      preview: { top: rect.top, left: Math.max(rect.left, Math.min(rect.right - 2, line)), width: 2, height: rect.height },
    };
  }
  const rect = hit.getBoundingClientRect();
  const edge = target === "main" || target === "side" ? "center" : splitEdge((x - rect.left) / rect.width, (y - rect.top) / rect.height);
  const horizontal = edge === "left" || edge === "right";
  const halves = divide({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, horizontal ? "x" : "y", .5);
  return { target, edge, preview: edge === "center" ? rect : halves[edge === "left" || edge === "top" ? 0 : 1] };
}
