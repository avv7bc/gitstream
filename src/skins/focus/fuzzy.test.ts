import { describe, expect, it } from "vitest";
import { fuzzyMatch, parseQuery, toSegments } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("пустой запрос совпадает со всем", () => {
    expect(fuzzyMatch("", "main")).toEqual({ score: 0, positions: [] });
  });

  it("подстрока без учёта регистра", () => {
    const r = fuzzyMatch("SYNC", "feature/sync-assistant");
    expect(r?.positions).toEqual([8, 9, 10, 11]);
  });

  it("подпоследовательность", () => {
    const r = fuzzyMatch("fsa", "feature/sync-assistant");
    expect(r).not.toBeNull();
    expect(r?.positions).toEqual([0, 8, 13]);
  });

  it("нет совпадения", () => {
    expect(fuzzyMatch("xyz", "main")).toBeNull();
  });

  it("подстрока с начала выше, чем в середине", () => {
    const a = fuzzyMatch("main", "main")!.score;
    const b = fuzzyMatch("main", "origin/remain")!.score;
    expect(a).toBeGreaterThan(b);
  });
});

describe("toSegments", () => {
  it("склеивает соседние символы", () => {
    expect(toSegments("abcd", [1, 2])).toEqual([
      { text: "a", hit: false },
      { text: "bc", hit: true },
      { text: "d", hit: false },
    ]);
  });
});

describe("parseQuery", () => {
  it("префиксы областей", () => {
    expect(parseQuery(">push")).toEqual({ scope: "action", query: "push" });
    expect(parseQuery("@ main")).toEqual({ scope: "branch", query: "main" });
    expect(parseQuery("#a1b2")).toEqual({ scope: "commit", query: "a1b2" });
    expect(parseQuery("/src")).toEqual({ scope: "file", query: "src" });
    expect(parseQuery("main")).toEqual({ scope: "all", query: "main" });
  });
});
