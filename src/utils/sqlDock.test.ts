import { describe, expect, it } from "vitest";
import { closePanel, dockPanel, groups, initialDock, locate, moveNavigatorToSources, restoreDock, saveDock, showPanel, showStructure, splitEdge } from "./sqlDock";

describe("SQL workbench", () => {
  it("reorders a strip in either direction and merges groups without duplicates", () => {
    const dock = initialDock(["q"]);
    const bottom = locate(dock, "rows")!;
    dockPanel(dock, "rows", bottom.id, "center", 3);
    expect(bottom.tabs).toEqual(["structure", "log", "rows"]);
    dockPanel(dock, "rows", bottom.id, "center", 0);
    expect(bottom.tabs).toEqual(["rows", "structure", "log"]);
    dockPanel(dock, "q", bottom.id, "center", 1);
    expect(dock.main).toBe(bottom);
    expect(bottom.tabs).toEqual(["rows", "q", "structure", "log"]);
    expect(bottom.active).toBe("q");
  });

  it.each(["top", "bottom", "left", "right"] as const)("splits %s and removes empty branches", edge => {
    const dock = initialDock(["q", "q2"]);
    const target = locate(dock, "q")!;
    dockPanel(dock, "q2", target.id, edge);
    expect(groups(dock.main).map(g => g.active)).toEqual(
      ["left", "top"].includes(edge) ? ["q2", "q", "rows"] : ["q", "q2", "rows"]);
    dockPanel(dock, "q2", target.id, "center");
    expect(groups(dock.main)).toHaveLength(2);
    expect(target.active).toBe("q2");
  });

  it("can close every panel, restore a neighbour and return panels to the sidebar", () => {
    const dock = initialDock(["q", "q2"]);
    closePanel(dock, "q");
    expect(locate(dock, "q2")?.active).toBe("q2");
    showPanel(dock, "q");
    expect(locate(dock, "q")?.tabs).toEqual(["q", "q2"]);
    for (const id of ["q","q2","rows","structure","log","objects"]) closePanel(dock, id);
    expect(dock.main).toBeNull();
    expect(dock.side).toBeNull();
    showPanel(dock, "objects");
    showPanel(dock, "q2");
    showPanel(dock, "rows");
    expect(groups(dock.main).map(g => g.active)).toEqual(["q2","rows"]);
    dockPanel(dock, "log", locate(dock, "objects")!.id, "center");
    expect(groups(dock.side)[0].tabs).toEqual(["objects","log"]);
  });

  it("saves the layout without retaining SQL tabs, then restores one fresh editor", () => {
    const dock = initialDock(["privateA", "privateB"]);
    closePanel(dock,"structure");
    dockPanel(dock, "privateB", locate(dock,"log")!.id, "right");
    if (dock.main && "axis" in dock.main) dock.main.ratio = .65;
    const saved = saveDock(dock, "privateB");
    expect(saved).not.toContain("private");
    const restored = restoreDock(saved,"new");
    expect(groups(restored.main).map(g => g.tabs)).toEqual([["rows","log"],["new"]]);
    expect(locate(restored,"structure")).toBeUndefined();
    expect(restored.closed[0].id).toBe("structure");
    expect(restoreDock("{broken", "q")).toMatchObject({ main: { axis:"y" } });
    expect(restoreDock('{"main":{"tabs":["log","log"]}}', "q").main).toMatchObject({axis:"y"});
  });

  it("uses the nearest edge and reserves the centre for grouping", () => {
    expect(splitEdge(.5,.5)).toBe("center");
    expect(splitEdge(.06,.57)).toBe("left");
    expect(splitEdge(.85,.96)).toBe("bottom");
    expect(splitEdge(.86,.43)).toBe("right");
    expect(splitEdge(.32,.08)).toBe("top");
  });
});

it("restores sizes and tab positions without persisting tab identities", () => {
  const dock = initialDock(["draft"]);
  if (!dock.main || !("axis" in dock.main)) throw Error("missing initial split");
  dock.main.ratio = .62;
  dockPanel(dock, "history", locate(dock, "rows")!.id, "center", 1);
  dockPanel(dock, "structure", locate(dock, "objects")!.id, "center");
  const restored = restoreDock(saveDock(dock, "draft"), "fresh");
  expect(restored.main).toMatchObject({ axis: "y", ratio: .62 });
  expect(groups(restored.main).map(g => g.tabs)).toEqual([["fresh"], ["rows", "history", "log"]]);
  expect(restored.side).toMatchObject({ tabs: ["objects", "structure"], active: "structure" });
});

it("leaves a sole tab and an invalid target untouched", () => {
  const dock = initialDock(["q"]);
  const before = JSON.stringify(dock);
  dockPanel(dock, "q", locate(dock, "q")!.id, "left");
  dockPanel(dock, "rows", "missing", "center");
  expect(JSON.stringify(dock)).toBe(before);
});

it("removes the old saved queries panel without resetting the other tabs", () => {
  const layout = {
    main: { tabs: ["editor", "history"], active: "history" },
    side: { tabs: ["objects", "saved"], active: "saved" },
    closed: ["log"],
  };
  const dock = restoreDock(JSON.stringify(layout), "new");
  expect(dock.main).toMatchObject({ tabs: ["new", "history"], active: "history" });
  expect(dock.side).toMatchObject({ tabs: ["objects"], active: "objects" });
  expect(dock.closed.map(item => item.id)).toEqual(["log"]);

  const closed = restoreDock(JSON.stringify({ ...layout, side: null, closed: ["saved", "log"] }), "new");
  expect(closed.closed.map(item => item.id)).toEqual(["log"]);
});

it("keeps the table under the pointer when structure shares the tree's tab group", () => {
  const dock = initialDock(["q"]);
  const tree = locate(dock, "objects")!;
  showStructure(dock, true);
  expect(locate(dock, "structure")?.active).toBe("structure");
  dockPanel(dock, "structure", tree.id, "center");
  showPanel(dock, "objects");
  showStructure(dock, true);
  expect(tree.active).toBe("objects");
  closePanel(dock, "structure");
  showStructure(dock, true);
  expect(tree.active).toBe("objects");
  showStructure(dock, false);
  expect(tree.active).toBe("structure");
});

it("removes the old object pane from restored layouts and preserves other docked tools", () => {
  const dock = initialDock(["query"]);
  dockPanel(dock, "log", locate(dock, "objects")!.id, "center");
  const restored = moveNavigatorToSources(restoreDock(saveDock(dock, "query"), "editor"));
  expect(restored.side).toMatchObject({ tabs: ["log"], active: "log" });
  expect(locate(restored, "editor")).toBeTruthy();
  expect(locate(restored, "objects")).toBeUndefined();

  closePanel(dock, "objects");
  expect(moveNavigatorToSources(dock).closed.some(tab => tab.id === "objects")).toBe(false);
});
