import type { SqlObject,SqlRows } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";
import { identifier,qualified } from "./sqlStudio";
import { relationName,quoteValue } from "./sqlTools";
import type { Link } from "./sqlRelations";

export interface JoinStep {link:Link; from:SqlObject; to:SqlObject; kind:"INNER"|"LEFT"}
export interface GraphField {table:SqlObject; column:string; aggregate:""|"COUNT"|"SUM"|"MIN"|"MAX"|"AVG"}

export function joinPlan(engine:SqlEngine,root:SqlObject,steps:JoinStep[],fields:GraphField[]) {
  const aliases=new Map<string,string>([[relationName(root),"t1"]]);
  const criteria=[];
  for(const step of steps) {
    const from=aliases.get(relationName(step.from));
    const key=relationName(step.to);
    if(!from || aliases.has(key)) return "";
    const alias="t"+(aliases.size+1);
    aliases.set(key,alias);
    const outward=relationName(step.from)===relationName(step.link.child);
    const predicate=step.link.pairs.map(([child,parent])=>from+"."+identifier(engine,outward?child:parent)
      +" = "+alias+"."+identifier(engine,outward?parent:child)).join(" AND ");
    criteria.push(`${step.kind} JOIN ${qualified(engine,step.to)} AS ${alias} ON ${predicate}`);
  }
  const picked=fields.filter(f=>f.column && aliases.has(relationName(f.table)));
  const column=(f:GraphField)=>aliases.get(relationName(f.table))+"."+identifier(engine,f.column);
  const aggregates=picked.some(f=>f.aggregate);
  const columns=picked.map(f=>f.aggregate?f.aggregate+"("+column(f)+")":column(f));
  const groups=picked.filter(f=>!f.aggregate).map(column);
  return ["SELECT "+(columns.join(", ") || "*"),"FROM "+qualified(engine,root)+" AS t1",...criteria,
    ...(aggregates&&groups.length?["GROUP BY "+groups.join(", ")]:[]),"LIMIT 100;"].join("\n");
}

export function linkRows(engine:SqlEngine,link:Link,from:SqlObject,row:SqlRows["rows"][number],columns:SqlRows["columns"]) {
  const outward=relationName(from)===relationName(link.child);
  const target=outward?link.parent:link.child;
  const terms=[];
  for(const [child,parent] of link.pairs) {
    const index=columns.findIndex(c=>c.name===(outward?child:parent));
    if(index<0 || row[index]===null || row[index]===undefined) return "";
    terms.push(identifier(engine,outward?parent:child)+" = "+quoteValue(engine,row[index]));
  }
  return `SELECT * FROM ${qualified(engine,target)} WHERE ${terms.join(" AND ")} LIMIT 100;`;
}
