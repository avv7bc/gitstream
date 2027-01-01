import type { SqlObject, SqlRows } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";
import { identifier, qualified } from "./sqlStudio";

type Rows = SqlRows["rows"];

export interface Link {
  child: SqlObject;
  parent: SqlObject;
  pairs: [string, string][];
  sql: string;
}

export function joins(engine: SqlEngine, rows: Rows) {
  const links = new Map<string, Link>();
  for (const [id, schema, table, column, otherSchema, otherTable, otherColumn] of rows) {
    if (!id || !schema || !table || !column || !otherSchema || !otherTable || !otherColumn) continue;
    if (!links.has(id)) links.set(id, {
      child: { schema, name: table, kind: "table" },
      parent: { schema: otherSchema, name: otherTable, kind: "table" },
      pairs: [], sql: "",
    });
    links.get(id)!.pairs.push([column, otherColumn]);
  }
  for (const link of links.values()) {
    const on = link.pairs.map(([a,b]) => `c.${identifier(engine,a)} = p.${identifier(engine,b)}`).join(" AND ");
    link.sql = `SELECT c.*, p.*\nFROM ${qualified(engine, link.child)} AS c\nLEFT JOIN ${qualified(engine, link.parent)} AS p ON ${on}\nLIMIT 100;`;
  }
  return [...links.values()];
}

export function columnDifferences(left: Rows, right: Rows) {
  const descriptors = (rows: Rows) => new Map(rows.map(([name, ...values]) => [name, values]));
  const a = descriptors(left), b = descriptors(right);
  return [...new Set([...a.keys(), ...b.keys()])].filter(name => JSON.stringify(a.get(name)) !== JSON.stringify(b.get(name)))
    .map(name => ({ name, left: a.get(name), right: b.get(name) }));
}

// EXCEPT compares sets, so duplicate counts are intentionally ignored.
export function distinctRows(engine: SqlEngine, left: SqlObject, right: SqlObject, a: Rows, b: Rows) {
  if (!a.length || a.length !== b.length || a.some(([name,type]) => !name || !b.some(row => row[0] === name && row[1] === type))) return "";
  const fields = a.map(row => identifier(engine, row[0]!)).join(", ");
  const select = (o: SqlObject) => "SELECT " + fields + " FROM " + qualified(engine,o);
  const side = (first: SqlObject, second: SqlObject, name: string) =>
    `SELECT '${name}' AS _side, delta.* FROM (${select(first)} EXCEPT ${select(second)}) AS delta`;
  return side(left,right,"A") + "\nUNION ALL\n" + side(right,left,"B") + ";";
}
