export const tools = ["objects", "rows", "structure", "log", "history"] as const;
export type Tool = typeof tools[number];
export type Edge = "left" | "right" | "top" | "bottom" | "center";
export type Area = "main" | "side";
export interface Group { id: string; tabs: string[]; active: string }
export interface Split { id: string; axis: "x" | "y"; ratio: number; first: Node; second: Node }
export type Node = Group | Split;
export interface Dock {
  main: Node | null;
  side: Node | null;
  closed: { id: string; group: string; index: number; area: Area }[];
}

export function isTool(id: string): id is Tool {
  return tools.some(tool => tool === id);
}

const group = (tabs: string[], active = tabs[0]): Group => ({ id: crypto.randomUUID(), tabs, active });
const split = (axis: Split["axis"], first: Node, second: Node, ratio = .5): Split =>
  ({ id: crypto.randomUUID(), axis, first, second, ratio });

export function initialDock(queries: string[], active?: string): Dock {
  const output = group(["rows", "structure", "log"]);
  return {
    main: queries.length ? split("y", group(queries, active), output, .48) : output,
    side: group(["objects"]),
    closed: [],
  };
}

export function groups(node: Node | null): Group[] {
  if (!node) return [];
  return "tabs" in node ? [node] : [...groups(node.first), ...groups(node.second)];
}

export function allGroups(dock: Dock) {
  return [...groups(dock.main), ...groups(dock.side)];
}

export function locate(dock: Dock, id: string) {
  return allGroups(dock).find(g => g.tabs.includes(id));
}

function replace(node: Node | null, id: string, next: Node | null): Node | null {
  if (!node || node.id === id) return next;
  if ("tabs" in node) return node;
  const first = replace(node.first, id, next);
  const second = replace(node.second, id, next);
  if (!first || !second) return first ?? second;
  node.first = first;
  node.second = second;
  return node;
}

function remove(dock: Dock, source: Group, id: string) {
  const index = source.tabs.indexOf(id);
  source.tabs.splice(index, 1);
  if (!source.tabs.length) {
    const area = groups(dock.side).includes(source) ? "side" : "main";
    dock[area] = replace(dock[area], source.id, null);
  } else if (source.active === id) {
    source.active = source.tabs[Math.min(index, source.tabs.length - 1)];
  }
}

export function closePanel(dock: Dock, id: string) {
  const source = locate(dock, id);
  if (!source) return;
  const area = groups(dock.side).includes(source) ? "side" : "main";
  dock.closed.unshift({ id, group: source.id, index: source.tabs.indexOf(id), area });
  remove(dock, source, id);
}

export function moveNavigatorToSources(dock: Dock) {
  const group = locate(dock, "objects");
  if (group) remove(dock, group, "objects");
  dock.closed = dock.closed.filter(item => item.id !== "objects");
  return dock;
}

export function dockPanel(dock: Dock, id: string, targetId: string, edge: Edge, index?: number) {
  const source = locate(dock, id);
  const target = allGroups(dock).find(g => g.id === targetId);
  const area = targetId === "side" || groups(dock.side).some(g => g.id === targetId) ? "side" : "main";
  if (!target && (targetId !== area || dock[area])) return;
  if (target === source && source?.tabs.length === 1) return;
  let at = index ?? target?.tabs.length ?? 0;
  if (source) {
    if (source === target && source.tabs.indexOf(id) < at) at--;
    remove(dock, source, id);
  }
  dock.closed = dock.closed.filter(item => item.id !== id);
  if (!target) {
    dock[area] = group([id]);
  } else if (edge === "center") {
    target.tabs.splice(at, 0, id);
    target.active = id;
  } else {
    const incoming = group([id]);
    const before = edge === "left" || edge === "top";
    const axis = edge === "left" || edge === "right" ? "x" : "y";
    dock[area] = replace(dock[area], target.id, before ? split(axis, incoming, target) : split(axis, target, incoming));
  }
}

export function showPanel(dock: Dock, id: string, preferred?: string) {
  const existing = locate(dock, id);
  if (existing) {
    existing.active = id;
    return;
  }
  const last = dock.closed.find(item => item.id === id);
  const target = allGroups(dock).find(g => g.id === (preferred ?? last?.group));
  if (target) return dockPanel(dock, id, target.id, "center", preferred ? undefined : last?.index);
  const area = last?.area ?? (id === "objects" ? "side" : "main");
  const candidates = groups(dock[area]);
  const peer = candidates.find(g => g.tabs.some(item => isTool(item) === isTool(id)));
  if (peer) dockPanel(dock, id, peer.id, "center");
  else if (!candidates.length) dockPanel(dock, id, area, "center");
  else dockPanel(dock, id, candidates[0].id, isTool(id) ? "bottom" : "top");
}

export function showStructure(dock: Dock, keepTree: boolean) {
  const tree = locate(dock, "objects");
  const keepVisible = keepTree && tree?.active === "objects";
  showPanel(dock, "structure");
  // Восстановленная вкладка может закрыть дерево между двумя кликами по таблице.
  if (keepVisible) tree.active = "objects";
}

export function splitEdge(x: number, y: number): Edge {
  const distances = [x, 1 - x, y, 1 - y];
  const nearest = Math.min(...distances);
  return nearest > .25 ? "center" : (["left", "right", "top", "bottom"] as const)[distances.indexOf(nearest)];
}

// На диск попадают только позиции инструментов и одного нового редактора, без содержимого сеанса.
export function saveDock(dock: Dock, current: string) {
  const ids = allGroups(dock).flatMap(g => g.tabs);
  const editor = ids.includes(current) ? current : ids.find(id => !isTool(id));
  function encode(node: Node | null): unknown {
    if (!node) return null;
    if ("tabs" in node) {
      const tabs = node.tabs.filter(id => isTool(id) || id === editor).map(id => id === editor ? "editor" : id);
      const active = node.active === editor ? "editor" : node.active;
      return tabs.length ? { tabs, active: tabs.includes(active) ? active : tabs[0] } : null;
    }
    const first = encode(node.first);
    const second = encode(node.second);
    return first && second ? { axis: node.axis, ratio: node.ratio, first, second } : first ?? second;
  }
  return JSON.stringify({ main: encode(dock.main), side: encode(dock.side),
    closed: dock.closed.filter(item => isTool(item.id)).map(item => item.id) });
}

export function restoreDock(raw: string | null, query: string): Dock {
  if (!raw) return initialDock([query]);
  try {
    const seen = new Set<string>();
    const data = JSON.parse(raw);
    function decode(node: any, depth = 0): Node {
      if (depth > tools.length + 1) throw Error();
      if (Array.isArray(node.tabs)) {
        const tabs = node.tabs.map((id: string) => {
          if ((!isTool(id) && id !== "editor" && id !== "saved") || seen.has(id)) throw Error();
          seen.add(id);
          return id === "editor" ? query : id;
        });
        if (!node.tabs.includes(node.active)) throw Error();
        return group(tabs, node.active === "editor" ? query : node.active);
      }
      if (!["x", "y"].includes(node.axis) || !Number.isFinite(node.ratio) || node.ratio <= 0 || node.ratio >= 1) throw Error();
      return split(node.axis, decode(node.first, depth + 1), decode(node.second, depth + 1), node.ratio);
    }
    const dock: Dock = { main: data.main === null ? null : decode(data.main),
      side: data.side === null ? null : decode(data.side), closed: [] };
    // Older layouts may still contain the retired saved queries panel.
    const saved = locate(dock, "saved");
    if (saved) remove(dock, saved, "saved");
    for (const id of data.closed) {
      if (id === "saved") continue;
      if (!isTool(id) || seen.has(id)) throw Error();
      seen.add(id);
      dock.closed.push({ id, area: id === "objects" ? "side" : "main", group: "", index: 0 });
    }
    if (!seen.has("editor")) showPanel(dock, query);
    return dock;
  } catch {
    return initialDock([query]);
  }
}
