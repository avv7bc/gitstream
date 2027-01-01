import { expect, it } from "vitest";
import { actions, design, draft, label, objectKey, qualified, sections, valueSql } from "./sqlStudio";

const table = { schema: 'My"Schema', name: "order", kind: "table" };

it("separates overloads and never previews routines as tables", () => {
  const fn = { ...table, kind: "function", id: 1, detail: "a integer" };
  expect(objectKey(fn)).not.toBe(objectKey({ ...fn, id: 2 }));
  expect(label(fn)).toBe("order(a integer)");
  expect(sections("postgres", fn)).toEqual(["source", "properties"]);
  expect(actions("sqlite", table)).not.toContain("modifyType");
  expect(actions("clickhouse", table)).not.toContain("foreignKey");
});

it("quotes database objects and values for their dialect", () => {
  expect(qualified("postgres", table)).toBe('"My""Schema"."order"');
  expect(valueSql("postgres", "O'Neil")).toBe("E'O''Neil'");
  expect(valueSql("sqlite", "")).toBe("''");
  expect(valueSql("clickhouse", null)).toBe("NULL");
});

it("builds a composite key and one statement per change", () => {
  const data = draft("postgres", "public");
  data.name = 'a"b';
  data.fields = ["a","b"].map(name => ({ name, type: "int", pk: true, required: true, initial: "" }));
  expect(design("postgres","table",data)).toBe('CREATE TABLE "public"."a""b" (\n  "a" int NOT NULL,\n  "b" int NOT NULL,\n  PRIMARY KEY ("a", "b")\n);');
  data.column = "first";
  expect(design("postgres","renameColumn",data,table)).toBe('ALTER TABLE "My""Schema"."order" RENAME COLUMN "first" TO "a""b";');
  expect(design("clickhouse","table",data)).toContain('ENGINE = MergeTree ORDER BY ("a", "b")');
  data.fields[0].type = 'int); DROP TABLE users; --';
  expect(design("postgres","table",data)).toBe("");
});

it("uses the right database grammar for sqlite indexes, schema changes and routines", () => {
  const data = draft("sqlite","main");
  data.name = "idx";
  data.selected = ["id"];
  expect(design("sqlite","index",data,{...table,schema:"main"})).toBe('CREATE INDEX "main"."idx" ON "order" ("id");');
  expect(design("clickhouse","schema",data)).toBe('CREATE DATABASE "idx";');
  expect(design("postgres","drop",data,{...table, kind:"procedure", detail:"a integer"}))
    .toBe('DROP PROCEDURE "My""Schema"."order"(a integer);');
});
