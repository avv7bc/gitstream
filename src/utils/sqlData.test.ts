import { expect, it } from "vitest";
import { sqlCsv, nullMarkers } from "./sqlRows";
import { parseCsv, changeRows, csvInsert, editableRow, type TableData } from "./sqlData";

const data: TableData = {
  engine: "postgres", object: { schema: "app", name: "notes", kind: "table" },
  names: ["a","b","label"], keys: ["a","b"],
};
const original = ["1","2",null];
it("requires the whole key and refuses placeholders, truncated values and ClickHouse sorting keys", () => {
  expect(editableRow(data, original)).toBe(true);
  for (const row of [["1",null,"x"], ["1","2","[BLOB · 2 bytes]"], ["1","2","x…"]]) {
    expect(editableRow(data,row)).toBe(false);
  }
  expect(editableRow({ ...data, keys: [] }, original)).toBe(false);
  expect(editableRow({ ...data, engine:"clickhouse" }, original)).toBe(false);
  expect(changeRows({ ...data, keys: ["missing"] }, "delete", [], original)).toBe("");
});
it("distinguishes empty text, NULL and default, and checks the original row on update", () => {
  expect(changeRows(data, "insert", [undefined,"",null])).toBe('INSERT INTO "app"."notes" ("b", "label") VALUES (E\'\', NULL);');
  const sql = changeRows(data,"update",["1","2","a'b"], original);
  expect(sql).toContain('SET "label" = E\'a\'\'b\'');
  expect(sql).toContain('"a" IS NOT DISTINCT FROM E\'1\' AND "b" IS NOT DISTINCT FROM E\'2\'');
  expect(sql).toContain('"label" IS NOT DISTINCT FROM NULL');
  expect(changeRows(data,"update",original,original)).toBe("");
});
it("imports quoted CSV fields with newlines, reordered headers and doubled quotes", () => {
  const csv = '\uFEFFlabel,a\r\n"one,\ntwo",1\r\n"say ""hello""",2\r\n';
  expect(csvInsert(data,csv)).toBe('INSERT INTO "app"."notes" ("label", "a") VALUES\n(E\'one,\ntwo\', E\'1\'),\n(E\'say "hello"\', E\'2\');');
  for (const invalid of ['a,b\n1', 'a,a\n1,1', 'c\n1', 'a\n"bad', 'a\n"1"x', 'a\nx\0']) {
    expect(csvInsert(data,invalid)).toBe("");
  }
});

it("round-trips CSV nulls, literal markers, empty strings and long text", () => {
  for (const marker of nullMarkers) {
    const rows = [[null, "", marker], ["1","2",'a"\r\n' + "я".repeat(9000)]];
    const csv = sqlCsv(data.names,rows,marker);
    expect(parseCsv(csv,marker)).toEqual([data.names,...rows]);
    expect(csvInsert(data,csv,marker)).toContain("(NULL, E'', E'");
  }
});
