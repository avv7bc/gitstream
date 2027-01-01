import type { SqlObject } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";
import { identifier, qualified, valueSql } from "./sqlStudio";

export interface Page {
  index: number;
  size: number;
  sort: { name: string; desc: boolean }[];
  filters: { name: string; value: string }[];
  keys: string[];
}

export function firstPage(keys: string[] = []): Page {
  return { index: 0, size: 100, sort: [], filters: [], keys };
}

export function pageSql(engine: SqlEngine, table: SqlObject, page = firstPage(), all = false) {
  const q = (name: string) => identifier(engine, name);
  const filters = page.filters.filter(f => f.value).map(({ name,value }) => {
    const v = valueSql(engine,value);
    if (engine === "clickhouse") return `positionCaseInsensitiveUTF8(toString(${q(name)}), ${v}) > 0`;
    const field = `lower(CAST(${q(name)} AS TEXT))`;
    return engine === "postgres" ? `strpos(${field}, lower(${v})) > 0` : `instr(${field}, lower(${v})) > 0`;
  });
  const sort = page.sort.map(s => q(s.name) + (s.desc ? " DESC" : " ASC"));
  for (const key of page.keys) if (!page.sort.some(s => s.name === key)) sort.push(q(key));
  return "SELECT * FROM " + qualified(engine,table)
    + (filters.length ? " WHERE " + filters.join(" AND ") : "")
    + (sort.length ? " ORDER BY " + sort.join(", ") : "")
    + (all ? "" : ` LIMIT ${page.size} OFFSET ${page.index * page.size}`) + ";";
}
