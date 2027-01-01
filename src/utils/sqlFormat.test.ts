import { expect, it } from "vitest";
import { formatSql } from "./sqlFormat";

for (const engine of ["postgres", "sqlite", "clickhouse"] as const) {
  it(`keeps a short ${engine} query on one line`, () => {
    const sql = "select *\nfrom logs.log\norder by t desc\nlimit 100;";
    expect(formatSql(sql, engine)).toBe("SELECT * FROM logs.log ORDER BY t DESC LIMIT 100;");
  });
}

it("keeps statements separate and preserves parameters and literal whitespace", () => {
  const sql = "select a,b from t where id=:id; select 'a;  b' as msg;";
  expect(formatSql(sql, "sqlite")).toBe("SELECT a, b FROM t WHERE id = :id;\nSELECT 'a;  b' AS msg;");
});

it("packs long queries by clause and is stable on a second pass", () => {
  const sql = "select id, name, created_at from accounts where active = true and group_id = :group_id order by created_at desc limit 100;";
  const result = formatSql(sql, "postgres");
  expect(result).toBe("SELECT id, name, created_at\nFROM accounts\nWHERE active = TRUE AND group_id = :group_id\nORDER BY created_at DESC\nLIMIT 100;");
  expect(formatSql(result, "postgres")).toBe(result);
});

it("keeps line breaks in quoted strings, identifiers and dollar-quoted content", () => {
  const result = formatSql("select 'a\n  b', \"c\n  d\", $$a\n  b$$ from t", "postgres");
  expect(result).toContain("'a\n  b'");
  expect(result).toContain('"c\n  d"');
  expect(result).toContain("$$a\n  b$$");
});

it("does not extend line comments over the following clause", () => {
  expect(formatSql("select a -- keep\nfrom t", "sqlite")).toBe("SELECT a -- keep\nFROM t");
  expect(formatSql("select a # keep\nfrom t", "clickhouse")).toBe("SELECT a # keep\nFROM t");
});

it("keeps ClickHouse name and type columns in their original case", () => {
  expect(formatSql("select name, type from logs.log where type = 'warn' order by t desc limit 100;", "clickhouse"))
    .toBe("SELECT name, type FROM logs.log WHERE type = 'warn' ORDER BY t DESC LIMIT 100;");
});
