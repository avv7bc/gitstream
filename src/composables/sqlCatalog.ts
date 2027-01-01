import { executeSql, type SqlObject, type SqlOperation, type SqlRows } from "./useSqlSources";
import type { SqlProfile } from "@/utils/sourceTree";
import { label } from "@/utils/sqlStudio";

export function catalogObjects(rows: SqlRows["rows"]): SqlObject[] {
  return rows.flatMap(([schema, name, kind, id, detail]) =>
    schema && name && kind ? [{ schema, name, kind, id: id ? Number(id) : undefined, detail: detail ?? "" }] : []);
}

export function matchesSqlObject(object: SqlObject, term: string) {
  return (object.schema + "." + label(object) + " " + object.kind).toLocaleLowerCase().includes(term);
}

export async function fetchSqlCatalog(profile: SqlProfile, operation: Extract<SqlOperation, { kind: "objects" | "search" }>, request: string) {
  const result = await executeSql(profile, operation, request);
  const items = catalogObjects(result.rows);
  return { items, more: items.length > 0 && result.truncated };
}
