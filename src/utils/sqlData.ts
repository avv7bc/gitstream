import type { SqlEngine } from "./sourceTree";
import type { SqlObject, SqlRows } from "@/composables/useSqlSources";
import { identifier, qualified, valueSql } from "./sqlStudio";

export interface TableData {
  engine: SqlEngine;
  object: SqlObject;
  names: string[];
  keys: string[];
}

export type Row = SqlRows["rows"][number];
export type DataAction = "insert" | "update" | "delete" | "import";

export function tableData(engine: SqlEngine, object: SqlObject, columns: SqlRows): TableData {
  const keys: string[] = [], names: string[] = [];
  for (const [name, , , , pk, hidden] of columns.rows) {
    if (name == null || (engine === "sqlite" && hidden === "1")) continue;
    names.push(name);
    if (engine === "postgres" ? pk === "t" : engine === "sqlite" && Number(pk) > 0) keys.push(name);
  }
  return { engine, object, names, keys: columns.truncated ? [] : keys };
}

export function editableRow(data: TableData, row: Row) {
  return data.engine !== "clickhouse" && data.object.kind === "table" && data.keys.length > 0
    && data.names.length === row.length && data.keys.every(k => row[data.names.indexOf(k)] != null)
    && !row.some(v => v?.endsWith("…") || v?.includes("\0") || /^\[BLOB · \d+ bytes\]$/.test(v ?? ""));
}

export function changeRows(data: TableData, action: Exclude<DataAction, "import">, values: (string | null | undefined)[], original?: Row) {
  const { engine, object, names } = data;
  const target = qualified(engine, object);
  const fields: string[] = [], params: string[] = [];
  for (const [index, value] of values.entries()) {
    if (value === undefined || value === original?.[index]) continue;
    if (value?.includes("\0") || index >= names.length) return "";
    fields.push(identifier(engine, names[index]));
    params.push(valueSql(engine, value));
  }
  if (action === "insert") {
    return fields.length ? `INSERT INTO ${target} (${fields.join(", ")}) VALUES (${params.join(", ")});` : "";
  }
  if (!original || !editableRow(data, original)) return "";
  const comparison = engine === "postgres" ? " IS NOT DISTINCT FROM " : " IS ";
  const predicate = names.map((name, i) => identifier(engine, name) + comparison + valueSql(engine, original[i])).join(" AND ");
  // Schema or key definitions may have changed since preview. Refuse an ambiguous match.
  const where = `WHERE ${predicate}\n  AND (SELECT count(*) FROM ${target} WHERE ${predicate}) = 1;`;
  if (action === "delete") return `DELETE FROM ${target}\n${where}`;
  const set = fields.map((name,i) => name + " = " + params[i]).join(", ");
  return set ? `UPDATE ${target} SET ${set}\n${where}` : "";
}

export function parseCsv(input: string, marker = "\\N"): Row[] {
  const rows: Row[] = [];
  let row: Row = [], value = "", quoted = false, closed = false;
  const field = () => rows.length && !closed && value === marker ? null : value;
  const text = input.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i+1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === "," || c === "\n" || c === "\r") {
      row.push(field());
      if (row.length > 2000) return [];
      value = "";
      closed = false;
      if (c === ",") continue;
      if (c === "\r" && text[i+1] === "\n") i++;
      rows.push(row);
      row = [];
    } else if (closed) return [];
    else if (c !== '"') value += c;
    else if (!value) quoted = true;
    else return [];
  }
  if (quoted) return [];
  if (closed || value || row.length) rows.push([...row, field()]);
  return rows;
}

export function csvInsert(data: TableData, input: string, marker?: string) {
  if (input.includes("\0") || new TextEncoder().encode(input).length > 1024 * 1024) return "";
  const [first, ...rows] = parseCsv(input, marker);
  const header = first?.map(name => name ?? "");
  if (!header || !rows.length || new Set(header).size !== header.length || header.some(name => !data.names.includes(name))
    || rows.some(row => row.length !== header.length)) return "";
  const fields = header.map(name => identifier(data.engine, name)).join(", ");
  const values = rows.map(row => "(" + row.map(value => valueSql(data.engine, value)).join(", ") + ")");
  const sql = `INSERT INTO ${qualified(data.engine, data.object)} (${fields}) VALUES\n${values.join(",\n")};`;
  return new TextEncoder().encode(sql).length > 1024 * 1024 ? "" : sql;
}

export interface GridRow {
  original?: Row;
  values: (string | null | undefined)[];
  remove: boolean;
}

export interface GridDraft {
  data: TableData;
  rows: GridRow[];
}

export function gridChanges(draft: GridDraft) {
  const commands: string[] = [];
  for (const {original,values,remove} of draft.rows) {
    if (!remove && original && values.every((v,i) => v === original[i])) continue;
    const sql = changeRows(draft.data,remove ? "delete" : original ? "update" : "insert",values,original);
    if (!sql) return "";
    commands.push(sql);
  }
  return commands.join("\n");
}
