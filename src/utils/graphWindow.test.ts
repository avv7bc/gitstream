import { expect, it } from "vitest";
import { commitRow, GRAPH_ROW_HEIGHT, visibleGraphRows } from "./graphWindow";

it("keeps a bounded window even for a million rows", () => {
  const offset = 50_000 * GRAPH_ROW_HEIGHT;
  expect(visibleGraphRows(offset, 480, 1_000_000)).toEqual({ start: 49_986, end: 50_034 });
  expect(visibleGraphRows(0, 480, 1_000_000)).toEqual({ start: 0, end: 34 });
});

it("includes only existing rows after the visible history shrinks", () => {
  expect(visibleGraphRows(120_000, 480, 2)).toEqual({ start: 0, end: 2 });
  expect(visibleGraphRows(0, 480, 0)).toEqual({ start: 0, end: 0 });
});

it("accounts for the working tree above HEAD without changing search indexes", () => {
  expect(commitRow(498, 499)).toBe(498);
  expect(commitRow(499, 499)).toBe(500);
  expect(commitRow(500, 499)).toBe(501);
  expect(commitRow(0, 0)).toBe(1);
  expect(commitRow(50, -1)).toBe(50);
});
