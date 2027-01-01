import type { SqlObject } from "@/composables/useSqlSources";
import { qualified } from "./sqlStudio";
import { fragment,quoteValue,sqlId } from "./sqlTools";

export const privileges = {
  TABLE:["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER","ALL PRIVILEGES"],
  SCHEMA:["USAGE","CREATE","ALL PRIVILEGES"],
  FUNCTION:["EXECUTE","ALL PRIVILEGES"],
} as const;

export interface AccessChange {
  action:string; role:string; member:string; login:boolean; inherit:boolean;
  scope:keyof typeof privileges; schema:string; object?:SqlObject; right:string;
  policy:string; using:string; check:string; policyCommand:string;
}

export function accessSql(d:AccessChange) {
  const q=(name:string)=>sqlId("postgres",name);
  if (!d.role.trim() && !["enable","disable","dropPolicy"].includes(d.action)) return "";
  const role=d.role.trim()?q(d.role):"";
  const object=d.object;
  const target=object && qualified("postgres",object);
  const properties=(d.login?"LOGIN":"NOLOGIN")+" "+(d.inherit?"INHERIT":"NOINHERIT");
  const rights:readonly string[]=privileges[d.scope] ?? [];
  const grant=(verb:string)=>verb==="grant"?"GRANT":"REVOKE";
  switch(d.action) {
    case "create": return `CREATE ROLE ${role} WITH ${properties};`;
    case "alter": return `ALTER ROLE ${role} WITH ${properties};`;
    case "drop": return `DROP ROLE ${role};`;
    case "grantMember": return d.member.trim()?`GRANT ${role} TO ${q(d.member)};`:"";
    case "revokeMember": return d.member.trim()?`REVOKE ${role} FROM ${q(d.member)};`:"";
    case "grant":
    case "revoke": {
      if (!rights.includes(d.right)) return "";
      const on=d.scope==="SCHEMA"?(d.schema.trim()?q(d.schema):""):target;
      if (!on || (d.scope==="FUNCTION" && object?.kind!=="function") || (d.scope==="TABLE" && object?.kind!=="table")) return "";
      return `${grant(d.action)} ${d.right} ON ${d.scope} ${on}${d.scope==="FUNCTION"?"("+(object?.detail ?? "")+")":""} ${d.action==="grant"?"TO":"FROM"} ${role};`;
    }
    case "defaultGrant":
    case "defaultRevoke": {
      if (!d.schema.trim() || !rights.includes(d.right)) return "";
      return `ALTER DEFAULT PRIVILEGES IN SCHEMA ${q(d.schema)} ${d.action==="defaultGrant"?"GRANT":"REVOKE"} ${d.right} ON ${d.scope}S ${d.action==="defaultGrant"?"TO":"FROM"} ${role};`;
    }
    case "enable": case "disable":
      return target && object?.kind==="table"?`ALTER TABLE ${target} ${d.action.toUpperCase()} ROW LEVEL SECURITY;`:"";
    case "dropPolicy":
      return target && d.policy.trim()?`DROP POLICY ${q(d.policy)} ON ${target};`:"";
    case "policy": {
      if (!target || object?.kind!=="table" || !d.policy.trim() ||
        !["ALL","SELECT","INSERT","UPDATE","DELETE"].includes(d.policyCommand) ||
        !fragment("postgres",d.using) || !fragment("postgres",d.check)) return "";
      return `CREATE POLICY ${q(d.policy)} ON ${target} FOR ${d.policyCommand} TO ${role}${d.using?" USING ("+d.using+")":""}${d.check?" WITH CHECK ("+d.check+")":""};`;
    }
    default:return "";
  }
}

export function mutationSql(object:SqlObject,predicate:string,assignment:string,remove:boolean) {
  if (!predicate.trim() || !fragment("clickhouse",predicate)
    || (!remove && (!assignment.trim() || !fragment("clickhouse",assignment)))) return "";
  return `ALTER TABLE ${qualified("clickhouse",object)} ${remove?"DELETE":"UPDATE "+assignment} WHERE (${predicate});`;
}

export function partitionSql(object:SqlObject,action:string,partition:string,expression:string) {
  const target=qualified("clickhouse",object);
  if (action==="TTL") return expression.trim() && fragment("clickhouse",expression)?`ALTER TABLE ${target} MODIFY TTL ${expression};`:"";
  if (!["ATTACH","DETACH","DROP","FREEZE"].includes(action) || !partition.trim()) return "";
  return `ALTER TABLE ${target} ${action} PARTITION ID ${quoteValue("clickhouse",partition)};`;
}
