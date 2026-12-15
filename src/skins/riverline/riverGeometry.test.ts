import { describe, it, expect } from "vitest";
import type { CommitInfo } from "@/types";
import {
  buildRiver,
  buildAxis,
  buildMiniPaths,
  commitsKey,
  lanePath,
  nodeX,
  placeBadges,
  relBucket,
  STEP,
  WT_ID,
} from "./riverGeometry";

function commit(over: Partial<CommitInfo>): CommitInfo {
  return {
    oid: "a".repeat(40),
    short_oid: "aaaaaaa",
    message: "msg",
    author: "Alice",
    author_email: "a@example.invalid",
    date: "2026-06-09T12:00:00+00:00",
    parents: [],
    refs: [],
    column: 0,
    lines: [],
    unpushed: false,
    ...over,
  };
}

describe("buildRiver", () => {
  it("разворачивает лог: новые справа", () => {
    const m = buildRiver([commit({ oid: "new" }), commit({ oid: "old" })], false);
    expect(m.nodes.map((n) => n.id)).toEqual(["old", "new"]);
    expect(m.nodes.map((n) => n.slot)).toEqual([0, 1]);
    expect(m.wtIndex).toBe(-1);
  });

  it("ставит рабочую копию прямо перед HEAD (правее него)", () => {
    const commits = [
      commit({ oid: "remote", lines: [{ from_column: 0, to_column: 0, color: 0, style: "tip" }] }),
      commit({
        oid: "head",
        refs: [{ name: "main", kind: "current-branch" }],
        lines: [{ from_column: 0, to_column: 0, color: 0, style: "straight" }],
      }),
      commit({ oid: "base" }),
    ];
    const m = buildRiver(commits, true);
    expect(m.nodes.map((n) => n.id)).toEqual(["base", "head", WT_ID, "remote"]);
    expect(m.wtThrough).toEqual([0]);
    expect(m.nodes.find((n) => n.id === "head")?.wtAbove).toBe(true);
  });

  it("без HEAD рабочая копия — в самом конце", () => {
    const m = buildRiver([commit({ oid: "x" })], true);
    expect(m.nodes.map((n) => n.id)).toEqual(["x", WT_ID]);
  });
});

describe("lanePath", () => {
  it("прямая линия идёт от правого (нового) края к левому", () => {
    const cx = nodeX(0);
    const d = lanePath({ from_column: 0, to_column: 0, color: 0, style: "straight" }, cx, 100, false);
    expect(d).toBe(`M ${cx + STEP / 2} 100 L ${cx - STEP / 2} 100`);
  });
  it("merge в первой строке не рисуется", () => {
    expect(lanePath({ from_column: 1, to_column: 0, color: 0, style: "merge-left" }, 50, 0, true)).toBe("");
  });
});

describe("placeBadges", () => {
  it("раскладывает соседние подписи по разным рядам", () => {
    const m = buildRiver(
      [
        commit({ oid: "b", refs: [{ name: "feature/long-branch-name", kind: "local-branch" }] }),
        commit({ oid: "a", refs: [{ name: "v1.2.3", kind: "tag" }] }),
      ],
      false,
    );
    const b = placeBadges(m.nodes);
    expect(b).toHaveLength(2);
    expect(new Set(b.map((x) => x.row)).size).toBe(2);
  });
  it("текущая ветка подписывается как HEAD → имя и идёт первой", () => {
    const m = buildRiver(
      [commit({ refs: [{ name: "v1", kind: "tag" }, { name: "main", kind: "current-branch" }] })],
      false,
    );
    const b = placeBadges(m.nodes);
    expect(b[0].text).toBe("HEAD → main");
    expect(b[0].row).toBe(0);
    expect(b[1].row).toBe(1);
  });
});

describe("relBucket / buildAxis", () => {
  const now = new Date(2026, 5, 10, 15, 0).getTime();
  it("склоняет по-русски", () => {
    expect(relBucket(new Date(2026, 5, 10, 9).getTime(), now, "ru").label).toBe("сегодня");
    expect(relBucket(new Date(2026, 5, 9, 9).getTime(), now, "ru").label).toBe("вчера");
    expect(relBucket(new Date(2026, 5, 7, 9).getTime(), now, "ru").label).toBe("3 дня");
    expect(relBucket(new Date(2026, 5, 4, 9).getTime(), now, "ru").label).toBe("6 дней");
    expect(relBucket(new Date(2024, 5, 4, 9).getTime(), now, "en").label).toBe("2 yr");
  });
  it("ставит метки при смене корзины и отмечает разрывы", () => {
    const iso = (d: Date) => d.toISOString();
    const m = buildRiver(
      [
        commit({ oid: "t", date: iso(new Date(2026, 5, 10, 10)) }),
        commit({ oid: "o", date: iso(new Date(2026, 3, 1, 10)) }),
      ],
      false,
    );
    const axis = buildAxis(m.nodes, now, "ru", 0);
    expect(axis.ticks.map((t) => t.label)).toEqual(["2 мес.", "сегодня"]);
    expect(axis.gaps).toHaveLength(1);
    expect(axis.todayX).toBe(nodeX(1) - STEP / 2);
  });
});

/** Линейная история из n коммитов: одно течение, у каждого прямая к родителю. */
function linear(n: number): CommitInfo[] {
  return Array.from({ length: n }, (_, i) =>
    commit({
      oid: `c${i}`,
      lines: [{ from_column: 0, to_column: 0, color: 0, style: i === n - 1 ? "tip" : "straight" }],
    }),
  );
}
const segCount = (d: string) => (d.match(/M/g) ?? []).length;

describe("buildMiniPaths", () => {
  it("без прореживания — по отрезку на линию, кривые → прямые", () => {
    const cx = nodeX(0);
    const m = buildRiver(
      [commit({ oid: "a", lines: [{ from_column: 0, to_column: 1, color: 2, style: "fork" }] })],
      false,
    );
    const p = buildMiniPaths(m, 0);
    expect(p).toEqual([{ key: "c2", color: 2, d: `M${cx} 0L${cx - STEP / 2} 26` }]);
  });
  it("прореживает большую историю, сохраняя непрерывность течения", () => {
    const m = buildRiver(linear(6000), false);
    const full = buildMiniPaths(m, 0, 10_000);
    const thin = buildMiniPaths(m, 0, 2000);
    expect(segCount(full[0].d)).toBe(6000);
    expect(segCount(thin[0].d)).toBeLessThanOrEqual(2001);
    // Отрезки стыкуются: конец каждого — начало следующего (идём справа налево).
    const segs = [...thin[0].d.matchAll(/M(-?[\d.]+) [\d.]+H(-?[\d.]+)/g)].map((x) => [+x[1], +x[2]]);
    const byStart = new Map(segs.map(([a, b]) => [a, b]));
    const xs = segs.map(([a]) => a).sort((a, b) => b - a);
    for (let i = 0; i < xs.length - 1; i++) expect(byStart.get(xs[i])).toBe(xs[i + 1]);
  });
});

describe("commitsKey", () => {
  it("одинаков для копии того же лога (поллинг) и меняется при реальных изменениях", () => {
    const a = linear(50);
    const copy = a.map((c) => ({ ...c, refs: [...c.refs], lines: [...c.lines] }));
    expect(commitsKey(copy)).toBe(commitsKey(a));
    const withRef = a.map((c, i) => (i === 0 ? { ...c, refs: [{ name: "main", kind: "local-branch" as const }] } : c));
    expect(commitsKey(withRef)).not.toBe(commitsKey(a));
    const pushed = a.map((c, i) => (i === 3 ? { ...c, unpushed: true } : c));
    expect(commitsKey(pushed)).not.toBe(commitsKey(a));
    expect(commitsKey(a.slice(1))).not.toBe(commitsKey(a));
  });
});
