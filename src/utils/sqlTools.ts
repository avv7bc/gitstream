import type { SqlObject, SqlRows } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";
import { identifier, valueSql } from "./sqlStudio";
import { splitScript } from "./sqlScript";

export const relationName = (o: SqlObject) => o.schema + "." + o.name;

export function catalogObjects(result: SqlRows): SqlObject[] {
  return result.rows.flatMap(([schema,name,kind,id,detail]) =>
    schema && name && kind ? [{schema,name,kind,id:id ? Number(id) : undefined,detail:detail ?? ""}] : []);
}

export function requireFull(result: SqlRows) {
  if (result.truncated) throw new RangeError("Result limit reached. Refine the selection and retry.");
  return result;
}

export function fragment(engine: SqlEngine, expression: string) {
  try {
    return !expression.includes("\0") && splitScript("SELECT " + expression + "\n",engine).length === 1;
  } catch {
    return false;
  }
}

export function sqlId(engine: SqlEngine, name: string) {
  if (!name.trim() || name.includes("\0")) throw new Error("Missing or invalid identifier");
  return identifier(engine,name);
}

export function quoteValue(engine: SqlEngine, value: string | null) {
  if (value?.includes("\0")) throw new Error("Invalid NUL in value");
  return valueSql(engine,value);
}
