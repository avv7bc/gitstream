import type { SqlObject } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";
import { sqlTokens } from "./sqlEditorTools";
import { changeRows,type TableData } from "./sqlData";
import { identifier,qualified } from "./sqlStudio";
import { quoteValue } from "./sqlTools";
import type { TextRow } from "./sqlTransfer";

export interface RowDifference {
  key:string; kind:"insert"|"update"|"delete"|"duplicate";
  from?:TextRow; to?:TextRow; sourceCount:number; targetCount:number;
}

export function compareRows(source:TextRow[],target:TextRow[],indices:number[]) {
  const groups=(rows:TextRow[])=>{
    const groups=new Map<string,TextRow[]>();
    for(const row of rows) {
      const key=JSON.stringify(indices.length?indices.map(i=>row[i]):row);
      const group=groups.get(key) ?? [];
      group.push(row);
      groups.set(key,group);
    }
    return groups;
  };
  const a=groups(source),b=groups(target);
  const changes:RowDifference[]=[];
  for(const key of new Set([...a.keys(),...b.keys()])) {
    const left=a.get(key) ?? [],right=b.get(key) ?? [];
    const sourceCount=left.length,targetCount=right.length;
    const duplicate=sourceCount>1 || targetCount>1;
    const sort=(rows:TextRow[])=>rows.map(r=>JSON.stringify(r)).sort();
    if(JSON.stringify(sort(left))===JSON.stringify(sort(right)))continue;
    changes.push({key,kind:duplicate?"duplicate":sourceCount===0?"delete":targetCount===0?"insert":"update",
      from:left[0],to:right[0],sourceCount,targetCount});
  }
  return changes;
}

export function rowSync(data:TableData,diff:RowDifference) {
  if(diff.kind==="duplicate" || !data.keys.length || (diff.to ?? diff.from)?.some(c=>/^\[BLOB · \d+ bytes\]$/.test(c??"")))return "";
  if(data.engine!=="clickhouse")return changeRows(data,diff.kind,diff.from ?? [],diff.to);
  if(diff.kind==="insert")return changeRows(data,"insert",diff.from ?? []);
  if (!diff.to || data.keys.some(k=>!data.names.includes(k)))return "";
  const where=data.names.map((name,i)=>identifier("clickhouse",name)+(diff.to![i]===null?" IS NULL":" = "+quoteValue("clickhouse",diff.to![i]))).join(" AND ");
  const table=qualified("clickhouse",data.object);
  if(diff.kind==="delete")return `ALTER TABLE ${table} DELETE WHERE ${where};`;
  const fields=data.names.flatMap((name,i)=>!data.keys.includes(name) && diff.from![i]!==diff.to![i]
    ? [identifier("clickhouse",name)+" = "+quoteValue("clickhouse",diff.from![i])]:[]);
  return fields.length?`ALTER TABLE ${table} UPDATE ${fields.join(", ")} WHERE ${where};`:"";
}

export function mapSchema(sql:string,engine:SqlEngine,from:string,to:string) {
  if(from===to)return sql;
  const tokens=sqlTokens(sql,engine);
  let start=0,output="";
  for(let i=0;i<tokens.length-1;i++) {
    const token=tokens[i];
    if(token.kind!=="name" || tokens[i+1].text!=="." ||
      ![from,identifier(engine,from)].includes(token.text))continue;
    output+=sql.slice(start,token.start)+identifier(engine,to);
    start=token.end;
  }
  return output+sql.slice(start);
}

export const schemaKey=(o:SqlObject)=>JSON.stringify([o.kind,o.name,o.kind==="function"||o.kind==="procedure"?o.detail:""]);
