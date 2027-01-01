import type { SqlEngine } from "./sourceTree";
import type { SqlObject, SqlSection } from "@/composables/useSqlSources";

export const kinds = ["table", "view", "materialized", "foreign", "function", "procedure", "sequence", "type", "index", "trigger", "dictionary"] as const;
export type ObjectKind = typeof kinds[number];
export type TableMenuAction = "open" | "edit" | "drop";
export const objectKey = (o: SqlObject) => JSON.stringify([o.schema, o.kind, o.name, o.id]);
export const isRelation = (o: SqlObject) => ["table", "view", "materialized", "foreign"].includes(o.kind);
export const isRoutine = (o: SqlObject) => ["function", "procedure"].includes(o.kind);
export function label(o: SqlObject) {
  if (isRoutine(o)) return o.name + "(" + (o.detail ?? "") + ")";
  if (o.kind === "trigger" && o.detail) return o.name + " · " + o.detail;
  return o.name;
}

export function identifier(engine: SqlEngine, name: string) {
  const clean = engine === "clickhouse" ? name.replaceAll("\\", "\\\\") : name;
  return '"' + clean.replaceAll('"', '""') + '"';
}

export function qualified(engine: SqlEngine, o: Pick<SqlObject, "schema" | "name">) {
  return [o.schema, o.name].map(value => identifier(engine, value)).join(".");
}

export function valueSql(engine: SqlEngine, value: string | null) {
  if (value === null) return "NULL";
  const clean = engine === "sqlite" ? value : value.replaceAll("\\", "\\\\");
  return (engine === "postgres" ? "E'" : "'") + clean.replaceAll("'", "''") + "'";
}

export function sections(engine: SqlEngine, o: SqlObject): SqlSection[] {
  if (engine === "postgres") {
    if (isRoutine(o)) return ["source", "properties"];
    if (o.kind === "index" || o.kind === "trigger") return ["source"];
    if (o.kind === "view") return ["columns", "source", "access", "properties"];
    if (o.kind === "materialized") return ["columns", "source", "indexes", "properties"];
    if (o.kind === "table") return ["columns", "source", "keys", "relations", "indexes", "triggers", "access", "properties"];
    if (isRelation(o)) return ["columns", "keys", "relations", "indexes", "triggers", "access", "properties"];
    return ["properties"];
  }
  if (!isRelation(o)) return ["source"];
  if (o.kind !== "table") return ["columns", "source"];
  return engine === "sqlite" ? ["columns", "keys", "relations", "indexes", "triggers", "source"]
    : ["columns", "source", "indexes", "properties"];
}

export type Action = "database" | "schema" | "table" | "view" | "sequence" | "function" | "procedure"
  | "rename" | "drop" | "addColumn" | "renameColumn" | "dropColumn" | "modifyType" | "setDefault"
  | "nullable" | "index" | "constraint" | "foreignKey" | "dropConstraint" | "comment" | "owner"
  | "move" | "clone" | "copyRows" | "materialized" | "grant" | "revoke" | "select" | "refresh" | "call" | "truncate" | "enum" | "analyze" | "trigger" | "reindex";

export function creations(engine: SqlEngine): Action[] {
  if (engine === "postgres") return ["table", "schema", "view", "materialized", "function", "procedure", "sequence", "enum", "database"];
  return engine === "clickhouse" ? ["table", "schema", "view", "function"] : ["table", "view"];
}

export function actions(engine: SqlEngine, o: SqlObject): Action[] {
  const list: Action[] = [];
  if (isRelation(o)) list.push("select", "copyRows");
  if (o.kind === "table") {
    list.push("addColumn", "renameColumn");
    if (engine !== "sqlite") list.push("modifyType");
    if (engine === "postgres") list.push("clone", "setDefault", "nullable", "constraint", "foreignKey", "dropConstraint");
    list.push("index");
    if (engine !== "clickhouse") list.push("trigger", "analyze", "reindex");
    if (engine !== "sqlite") list.push("truncate");
    list.push("dropColumn");
  }
  if (engine === "postgres") {
    if (isRoutine(o)) list.push("call");
    if (isRelation(o)) list.push("grant", "revoke");
    if (isRelation(o) || isRoutine(o) || o.kind === "type") list.push("move");
    if (o.kind === "materialized") list.push("refresh");
    if (o.kind !== "trigger") list.push("rename", "comment");
    if (!["index", "trigger"].includes(o.kind)) list.push("owner");
  } else if (o.kind === "table" || (engine === "clickhouse" && o.kind === "view")) {
    list.push("rename");
  }
  if (engine !== "clickhouse" || o.kind !== "schema") list.push("drop");
  return list;
}

export const columnTypes: Record<SqlEngine, string[]> = {
  postgres: ["integer", "bigint", "serial", "bigserial", "text", "varchar(255)", "boolean", "date",
    "timestamp", "timestamptz", "numeric(12,2)", "uuid", "jsonb", "bytea"],
  clickhouse: ["String", "UInt64", "Int32", "Float64", "Date", "DateTime", "UUID", "Nullable(String)"],
  sqlite: ["INTEGER", "TEXT", "REAL", "BLOB", "NUMERIC"],
};

export function emptyField(engine: SqlEngine) {
  return { name: "", type: engine === "clickhouse" ? "String" : engine === "postgres" ? "text" : "TEXT", required: false, pk: false, initial: "", codec: "" };
}

export interface RoutineArg {
  name: string;
  type: string;
  mode: string;
  optional: boolean;
  value: string;
}

export function draft(engine: SqlEngine, schema: string) {
  return {
    name: "", schema, column: "", fields: [emptyField(engine)], selected: [] as string[], expression: "",
    args: "", parameters: null as RoutineArg[] | null, returns: "integer", language: "sql", unique: false, required: false, key: "UNIQUE",
    target: "", targetSchema: schema, targetColumn: "", condition: "", limit: 100, descending: false,
    references: [] as {local:string; remote:string}[], onDelete:"NO ACTION", onUpdate:"NO ACTION",
    deferred:"", indexMethod:"btree", indexExpression:"", indexPredicate:"", include:"",
    tableEngine:"MergeTree", partition:"", ttl:"", projectionName:"", projectionSql:"",
    privilege: "SELECT", timing: "AFTER", event: "INSERT", owner: "",
  };
}
export type Draft = ReturnType<typeof draft>;

export function destructive(action: Action) {
  return ["drop", "dropColumn", "dropConstraint", "truncate"].includes(action);
}

export function design(engine: SqlEngine, action: Action, d: Draft, object?: SqlObject): string {
  const pg = engine === "postgres", ch = engine === "clickhouse";
  const q = (name: string) => identifier(engine, name);
  const name = q(d.name);
  const target = qualified(engine, d);
  const list = d.selected.map(q).join(", ");
  const col = q(d.column);
  const expression = d.expression.trim();
  const valid = (value: string) => value.trim() && !value.includes("\0") && (!pg || new TextEncoder().encode(value).length <= 63);
  const fragment = (value: string) => !/;|--|\/\*|\0/.test(value);
  if (!object && (!valid(d.name) || (!["database","schema"].includes(action) && !valid(d.schema)))) return "";
  if (["move", "clone", "copyRows"].includes(action) && !valid(d.schema)) return "";
  if (["clone", "copyRows", "rename", "renameColumn", "index", "constraint", "foreignKey", "dropConstraint", "trigger"].includes(action) && !valid(d.name)) return "";
  if (["renameColumn", "nullable", "modifyType", "setDefault", "dropColumn", "foreignKey"].includes(action) && !d.column) return "";
  const fields = action === "addColumn" ? d.fields.slice(0, 1) : d.fields;
  const column = (f: Draft["fields"][number]) =>
    q(f.name) + " " + f.type.trim() + (f.required && !ch ? " NOT NULL" : "") + (f.initial.trim() ? " DEFAULT " + f.initial.trim() : "") + (ch && f.codec ? " CODEC(" + f.codec + ")" : "");
  if (action === "table" || action === "addColumn") {
    if (!fields.length || fields.some(f => !valid(f.name) || !f.type.trim() || !fragment(f.type) || !fragment(f.initial) || (ch && !fragment(f.codec)))
      || new Set(fields.map(f => f.name)).size !== fields.length) return "";
  }
  const owner = d.owner.trim() ? " AUTHORIZATION " + q(d.owner) : "";
  switch (action) {
    case "schema": return ch ? `CREATE DATABASE ${name};` : `CREATE SCHEMA ${name}${owner};`;
    case "database": return `CREATE DATABASE ${name}${d.owner ? " OWNER " + q(d.owner) : ""};`;
    case "table": {
      const defs = fields.map(column);
      const pk = fields.filter(f => f.pk).map(f => q(f.name)).join(", ");
      if (!ch && pk) defs.push(`PRIMARY KEY (${pk})`);
      if (ch && (!["MergeTree","ReplacingMergeTree","SummingMergeTree","AggregatingMergeTree","Log","Memory"].includes(d.tableEngine)
        || ![d.partition,d.ttl,d.projectionSql].every(fragment))) return "";
      if (ch && d.projectionSql) {
        if (!d.tableEngine.endsWith("MergeTree") || !valid(d.projectionName)) return "";
        defs.push(`PROJECTION ${q(d.projectionName)} (${d.projectionSql})`);
      }
      const engineSql = !ch ? "" : " ENGINE = "+d.tableEngine+(d.tableEngine.endsWith("MergeTree")
        ? " ORDER BY "+(pk ? "("+pk+")" : "tuple()")+(d.partition ? " PARTITION BY "+d.partition : "")+(d.ttl ? " TTL "+d.ttl : "") : "");
      return `CREATE TABLE ${target} (\n  ${defs.join(",\n  ")}\n)${engineSql};`;
    }
    case "sequence": return `CREATE SEQUENCE ${target};`;
    case "enum": {
      const values = expression.split("\n").filter(Boolean).map(v => valueSql(engine, v));
      return values.length ? `CREATE TYPE ${target} AS ENUM (${values.join(", ")});` : "";
    }
    case "materialized":
    case "view": return expression ? `CREATE ${action === "materialized" ? "MATERIALIZED " : ""}VIEW ${target} AS\n${expression.replace(/;$/, "")};` : "";
    case "function":
    case "procedure": {
      if (!expression || !fragment(d.args)) return "";
      if (ch) return `CREATE FUNCTION ${name} AS (${d.args}) -> ${expression};`;
      if (expression.includes("$body$") || (action === "function" && (!d.returns.trim() || !fragment(d.returns)))) return "";
      const result = action === "function" ? " RETURNS " + d.returns : "";
      return `CREATE ${action.toUpperCase()} ${target}(${d.args})${result}\nLANGUAGE ${d.language} AS $body$\n${expression}\n$body$;`;
    }
  }
  if (!object) return "";
  const obj = qualified(engine, object);
  const alter = "ALTER TABLE " + obj;
  const type = ({ materialized: pg ? "MATERIALIZED VIEW" : "VIEW", foreign: "FOREIGN TABLE" } as Record<string, string>)[object.kind] ?? object.kind.toUpperCase();
  const identity = object.kind === "schema" || (ch && isRoutine(object)) ? q(object.name)
    : pg && isRoutine(object) ? `${obj}(${object.detail ?? ""})`
    : pg && object.kind === "trigger" ? `${q(object.name)} ON ${q(object.schema)}.${q(object.detail ?? "")}` : obj;
  switch (action) {
    case "clone": return `CREATE TABLE ${target} (LIKE ${obj} INCLUDING ALL);`;
    case "copyRows": return `CREATE TABLE ${target}${ch ? " ENGINE = MergeTree ORDER BY tuple()" : ""} AS SELECT * FROM ${obj};`;
    case "move": return `ALTER ${type} ${identity} SET SCHEMA ${q(d.schema)};`;
    case "rename": return ch ? `RENAME TABLE ${obj} TO ${q(object.schema)}.${name};` : `ALTER ${type} ${identity} RENAME TO ${name};`;
    case "drop": return `DROP ${type} ${identity};`;
    case "truncate": return `TRUNCATE TABLE ${obj};`;
    case "addColumn": return `${alter} ADD COLUMN ${column(fields[0])};`;
    case "renameColumn": return `${alter} RENAME COLUMN ${col} TO ${name};`;
    case "dropColumn": return `${alter} DROP COLUMN ${col};`;
    case "modifyType": return expression && fragment(expression) ? `${alter} ${pg ? "ALTER" : "MODIFY"} COLUMN ${col} ${pg ? "TYPE " : ""}${expression};` : "";
    case "nullable": return `${alter} ALTER COLUMN ${col} ${d.required ? "SET" : "DROP"} NOT NULL;`;
    case "setDefault": return fragment(expression) ? `${alter} ALTER COLUMN ${col} ${expression ? "SET DEFAULT " + expression : "DROP DEFAULT"};` : "";
    case "index": {
      if (pg) {
        if (!["btree","hash","gist","spgist","gin","brin"].includes(d.indexMethod) ||
          ![d.indexExpression,d.indexPredicate].every(fragment)) return "";
        const keys = [list,d.indexExpression].filter(Boolean).join(", ");
        if (!keys) return "";
        const include = d.include ? " INCLUDE ("+d.include.split(",").map(n=>q(n.trim())).join(", ")+")" : "";
        return `CREATE ${d.unique?"UNIQUE ":""}INDEX ${name} ON ${obj}${d.indexMethod==="btree"?"":" USING "+d.indexMethod} (${keys})${include}${d.indexPredicate?" WHERE "+d.indexPredicate:""};`;
      }
      if (!list) return "";
      if (ch) return `${alter} ADD INDEX ${name} (${list}) TYPE minmax GRANULARITY 1;`;
      const on = pg ? obj : q(object.name);
      return `CREATE ${d.unique ? "UNIQUE " : ""}INDEX ${pg ? name : q(object.schema) + "." + name} ON ${on} (${list});`;
    }
    case "constraint": {
      const body = d.key === "CHECK" ? expression : list;
      return body && (d.key !== "CHECK" || fragment(body)) ? `${alter} ADD CONSTRAINT ${name} ${d.key} (${body});` : "";
    }
    case "foreignKey": {
      const pairs = [{local:d.column,remote:d.targetColumn},...d.references];
      const behavior = ["NO ACTION","RESTRICT","CASCADE","SET NULL","SET DEFAULT"];
      if (!valid(d.targetSchema) || !valid(d.target) || pairs.some(({local,remote})=>!valid(local)||!valid(remote))
        || new Set(pairs.map(p=>p.local)).size!==pairs.length || new Set(pairs.map(p=>p.remote)).size!==pairs.length
        || !behavior.includes(d.onDelete) || !behavior.includes(d.onUpdate)
        || !["","DEFERRABLE INITIALLY IMMEDIATE","DEFERRABLE INITIALLY DEFERRED"].includes(d.deferred)) return "";
      return `${alter} ADD CONSTRAINT ${name} FOREIGN KEY (${pairs.map(p=>q(p.local)).join(", ")}) REFERENCES ${q(d.targetSchema)}.${q(d.target)} (${pairs.map(p=>q(p.remote)).join(", ")})${d.onDelete==="NO ACTION"?"":" ON DELETE "+d.onDelete}${d.onUpdate==="NO ACTION"?"":" ON UPDATE "+d.onUpdate}${d.deferred?" "+d.deferred:""};`;
    }
    case "dropConstraint": return `${alter} DROP CONSTRAINT ${name};`;
    case "comment": return `COMMENT ON ${type} ${identity} IS ${valueSql(engine, d.expression || null)};`;
    case "grant": return valid(d.owner) ? `GRANT ${d.privilege} ON TABLE ${obj} TO ${q(d.owner)};` : "";
    case "revoke": return valid(d.owner) ? `REVOKE ${d.privilege} ON TABLE ${obj} FROM ${q(d.owner)};` : "";
    case "owner": return valid(d.owner) ? `ALTER ${type} ${identity} OWNER TO ${q(d.owner)};` : "";
    case "refresh": return `REFRESH MATERIALIZED VIEW ${obj};`;
    case "analyze": return `ANALYZE ${obj};`;
    case "reindex": return `REINDEX ${pg ? "TABLE " : ""}${obj};`;
    case "trigger": {
      if (!expression) return "";
      const body = pg ? "EXECUTE FUNCTION " + expression : "BEGIN\n" + expression.replace(/;$/, "") + ";\nEND";
      return `CREATE TRIGGER ${name} ${d.timing} ${d.event} ON ${obj} FOR EACH ROW\n${body};`;
    }
    case "call": {
      if (!pg || !d.parameters) return "";
      const procedure = object.kind === "procedure";
      const args: string[] = [];
      let omitted = false;
      for (const arg of d.parameters) {
        if (arg.mode === "t" || arg.mode === "o") {
          if (procedure) args.push("NULL");
          continue;
        }
        const value = arg.value.trim();
        if (!value && arg.optional) { omitted = true; continue; }
        if (omitted || !value || !fragment(value) || !arg.type) return "";
        args.push(`${arg.mode === "v" ? "VARIADIC " : ""}(${value})::${arg.type}`);
      }
      return `${procedure ? "CALL" : "SELECT * FROM"} ${obj}(${args.join(", ")});`;
    }
    case "select": {
      if (!Number.isInteger(d.limit) || d.limit < 1 || d.limit > 1000 || !fragment(d.condition)) return "";
      const where = d.condition.trim() ? "\nWHERE " + d.condition.trim() : "";
      const order = d.column ? "\nORDER BY " + col + (d.descending ? " DESC" : " ASC") : "";
      return `SELECT ${list || "*"} FROM ${obj}${where}${order}\nLIMIT ${d.limit};`;
    }
  }
}

export function toolsFor(engine: SqlEngine) {
  const tools: { name: "sessions" | "roles" | "locks" | "size" | "version" | "integrity"; sql: string }[] = [];
  if (engine === "postgres") {
    tools.push(
      { name: "sessions", sql: "SELECT pid, datname, usename, application_name, state, query_start, query FROM pg_stat_activity ORDER BY query_start DESC;" },
      { name: "locks", sql: "SELECT pid, locktype, relation::regclass, mode, granted, pg_blocking_pids(pid) FROM pg_locks WHERE database = (SELECT oid FROM pg_database WHERE datname=current_database());" },
      { name: "roles", sql: "SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles ORDER BY rolname;" },
      { name: "size", sql: "SELECT schemaname, relname, n_live_tup, pg_total_relation_size(relid) AS bytes FROM pg_stat_user_tables ORDER BY bytes DESC;" },
    );
  } else if (engine === "clickhouse") {
    tools.push(
      { name: "sessions", sql: "SELECT user, elapsed, read_rows, memory_usage, query FROM system.processes ORDER BY elapsed DESC;" },
      { name: "roles", sql: "SELECT name, storage FROM system.roles ORDER BY name;" },
      { name: "size", sql: "SELECT database, name, engine, total_rows, total_bytes FROM system.tables ORDER BY total_bytes DESC;" },
    );
  } else {
    tools.push({ name: "integrity", sql: "PRAGMA quick_check;" }, { name: "size", sql: "SELECT name, sum(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC;" });
  }
  tools.push({ name: "version", sql: engine === "sqlite" ? "SELECT sqlite_version();" : "SELECT version();" });
  return tools;
}
