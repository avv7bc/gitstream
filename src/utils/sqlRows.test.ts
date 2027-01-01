import { expect, it } from "vitest";
import { visibleSqlRows, sqlCsv } from "./sqlRows";

it("sorts signed decimal amounts and 64-bit ids without rounding the original rows", () => {
  const values = ["-2.2", "1.2", "-15", "1.11", "9007199254740993", "9007199254740992"];
  const rows = values.map(value => [value]);
  const result = visibleSqlRows(rows, "", { index: 0, descending: false });
  expect(result.flat()).toEqual(["-15", "-2.2", "1.11", "1.2", "9007199254740992", "9007199254740993"]);
  expect(rows.flat()).toEqual(values);
});

it("exports every matching row in display order, escaping CSV cells", () => {
  const rows = Array.from({ length: 102 }, (_, index) => ["Item " + index, null]);
  rows.push(["Other", null]);
  const filtered = visibleSqlRows(rows, "ITEM", { index: 0, descending: true });
  const csv = sqlCsv(['a"b', "c"], filtered);
  expect(csv.split("\r\n")).toHaveLength(103);
  expect(csv).toMatch(/^"a""b","c"\r\n"Item 101",\\N/);
  expect(csv.endsWith('"Item 0",\\N')).toBe(true);
});

it("keeps the original array when neither sorting nor filtering", () => {
  const rows = [["alpha"], [null]];
  expect(visibleSqlRows(rows, "", null)).toBe(rows);
});

it("sorts scientific notation, negative values and NULL consistently", () => {
  const rows = [["1e-5"], ["-0.1"], ["2.0"], ["-2E+2"], [null], ["0.02"]];
  expect(visibleSqlRows(rows, "", { index: 0, descending: true }).flat())
    .toEqual(["2.0", "0.02", "1e-5", "-0.1", "-2E+2", null]);
});

it("combines text and exact cell filters before sorting, distinguishing NULL and an empty value", () => {
  const rows = [["alpha-2", null], ["alpha-1", null], ["alpha-3", ""], ["beta", null]];
  const sort = { index: 0, descending: false };
  expect(visibleSqlRows(rows, "alpha", sort, [{ index: 1, value: null, exclude: false }]))
    .toEqual([rows[1], rows[0]]);
  expect(visibleSqlRows(rows, "alpha", sort, [{ index: 1, value: null, exclude: true }]))
    .toEqual([rows[2]]);
});
