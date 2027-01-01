import type { SqlRows } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";

export interface PlanNode {
  title:string;
  depth:number;
  cost?:number;
  rows?:number;
  time?:number;
  detail?:string;
}

type Json=Record<string,unknown>;
function json(value:unknown):Json { return value && typeof value==="object"?value as Json:{}; }
function number(value:unknown) { return typeof value==="number"&&Number.isFinite(value)?value:undefined; }

export function planRows(engine:SqlEngine, result:SqlRows) {
  const nodes:PlanNode[]=[];
  if (engine==="sqlite") {
    const records=result.rows.map(([id,parent,,detail])=>({id,parent,detail}));
    function depth(parent:string|null,seen:Set<string>):number {
      if (!parent || parent==="0" || seen.has(parent)) return 0;
      seen.add(parent);
      const ancestor=records.find(row=>row.id===parent);
      return ancestor?1+depth(ancestor.parent,seen):0;
    }
    return records.map(row=>({title:row.detail??"",depth:depth(row.parent,new Set())}));
  }
  const parsed:unknown=JSON.parse(result.rows.map(row=>row[0] ?? "").join("\n"));
  function visit(raw:unknown,depth:number) {
    const n=json(raw);
    const child=n.Plans;
    nodes.push({
      title:String(n["Node Type"] ?? n["Plan Step"] ?? n["Description"] ?? "Plan"),
      depth,cost:number(n["Total Cost"]),rows:number(n["Actual Rows"] ?? n["Plan Rows"]),
      time:number(n["Actual Total Time"]),
      detail:[n["Relation Name"],n["Index Name"],n["Filter"],n["Index Cond"],n["Description"]].filter(Boolean).join(" · "),
    });
    if (Array.isArray(child)) for (const step of child) visit(step,depth+1);
  }
  for(const entry of Array.isArray(parsed)?parsed:[parsed]) visit(json(entry).Plan ?? entry,0);
  return nodes;
}
