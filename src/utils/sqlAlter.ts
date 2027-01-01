import type { SqlEngine } from "./sourceTree";
import type { SqlObject, SqlRows } from "@/composables/useSqlSources";
import { design, draft, emptyField, type Action } from "./sqlStudio";

type Field = ReturnType<typeof emptyField>;
export interface AlterField extends Field {
  before?: Field;
  removed: boolean;
}

export function alterFields(engine: SqlEngine, columns: SqlRows): AlterField[] {
  return columns.rows.map(([name,type,nullable,initial,pk]) => {
    const before = {codec:"",name:name ?? "",type:type ?? "",initial:initial ?? "",
      required:engine !== "clickhouse" && (nullable === "f" || nullable === "0"),
      pk:pk === "t" || Number(pk)>0};
    return {...before,before,removed:false};
  });
}

export function alterPlan(engine: SqlEngine, table: SqlObject, fields: AlterField[]) {
  const commands: string[] = [];
  let risk = false;
  const kept = fields.filter(f=>!f.removed);
  if (!kept.length || new Set(kept.map(f=>f.name)).size !== kept.length) return;
  for (const field of fields) {
    const old = field.before;
    const d = draft(engine,table.schema);
    d.column = old?.name ?? "";
    d.fields = [field];
    function add(action: Action) { commands.push(design(engine,action,d,table)); }
    if (field.removed) {
      if (old) { risk = true; add("dropColumn"); }
      continue;
    }
    if (!old) { add("addColumn"); continue; }
    if (old.name !== field.name) {
      d.name = field.name;
      add("renameColumn");
      d.column = field.name;
    }
    if (old.type !== field.type) {
      if (engine === "sqlite") return;
      risk = true;
      d.expression = field.type;
      add("modifyType");
    }
    if (engine === "postgres") {
      if (old.required !== field.required) { d.required=field.required; add("nullable"); }
      if (old.initial !== field.initial) { d.expression=field.initial; add("setDefault"); }
    }
  }
  if (!commands.length || commands.some(cmd=>!cmd)) return;
  return {sql:commands.join("\n"),risk};
}
