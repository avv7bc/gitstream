import { expect, it } from "vitest";
import { actions, columnTypes, design, destructive, draft, label, objectKey, qualified, sections, valueSql } from "./sqlStudio";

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
  data.fields = ["a","b"].map(name => ({ name, type: "int", pk: true, required: true, codec:"", initial: "" }));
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

it("offers dialect-specific table copies and schema transfers", () => {
  const d = draft("postgres","archive");
  d.name = "backup";
  expect(design("postgres","clone",d,table)).toBe('CREATE TABLE "archive"."backup" (LIKE "My""Schema"."order" INCLUDING ALL);');
  expect(design("sqlite","copyRows",{ ...d, schema:"main" },{...table,schema:"main"}))
    .toBe('CREATE TABLE "main"."backup" AS SELECT * FROM "main"."order";');
  expect(design("postgres","move",d,table)).toBe('ALTER TABLE "My""Schema"."order" SET SCHEMA "archive";');
  expect(actions("sqlite",table)).not.toContain("clone");
});

it("quotes roles for GRANT and preserves the selected overload on changes", () => {
  const d = draft("postgres","public");
  d.owner = 'data"team';
  expect(design("postgres","grant",d,table)).toBe('GRANT SELECT ON TABLE "My""Schema"."order" TO "data""team";');
  expect(design("postgres","owner",d,{...table, kind:"function", detail:"arg integer"}))
    .toBe('ALTER FUNCTION "My""Schema"."order"(arg integer) OWNER TO "data""team";');
});

it("casts input arguments to the selected overload and handles INOUT, OUT and defaults", () => {
  const d = draft("postgres","public");
  const fn = {schema:"public", name:"answer", kind:"function"};
  expect(design("postgres","call",d,fn)).toBe("");
  const input = {name:"a",type:"integer",mode:"i",optional:false,value:"'42'"};
  d.parameters = [input];
  expect(design("postgres","call",d,fn)).toBe('SELECT * FROM "public"."answer"((\'42\')::integer);');
  d.parameters = [{...input,mode:"b"}, {...input,mode:"o"}, {...input,optional:true,value:""}];
  expect(design("postgres","call",d,{...fn,kind:"procedure"})).toBe('CALL "public"."answer"((\'42\')::integer, NULL);');
});

it.each(["sqlite", "postgres", "clickhouse"] as const)("previews every suggested %s column type", engine => {
  const d = draft(engine, "main");
  d.name = "example";
  const field = d.fields[0];
  field.name = "value";
  expect(columnTypes[engine]).toContain(field.type);
  for (const type of columnTypes[engine]) {
    field.type = type;
    expect(design(engine, "table", d)).toContain('"value" ' + type);
  }
});

it.each(["sqlite", "postgres", "clickhouse"] as const)("quotes the exact %s table for confirmed deletion", engine => {
  const target = { ...table, name: 'a"b' };
  expect(destructive("drop")).toBe(true);
  expect(design(engine, "drop", draft(engine, target.schema), target)).toBe('DROP TABLE "My""Schema"."a""b";');
});
