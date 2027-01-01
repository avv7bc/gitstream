import { expect,it } from "vitest";
import { bindParameters,errorOffset,parameters,queryRelations } from "./sqlEditorTools";
import { accessSql,mutationSql,partitionSql,type AccessChange } from "./sqlAdmin";
import { compareRows,mapSchema,rowSync } from "./sqlSync";
import { csvRows } from "./sqlTransfer";
import { joinPlan,linkRows } from "./sqlGraph";
import { routineDeclaration } from "./sqlRoutine";
import { planRows } from "./sqlPlans";
import { design,draft } from "./sqlStudio";
import { joins } from "./sqlRelations";
import type { SqlRows } from "@/composables/useSqlSources";

const orders={schema:"public",name:"orders",kind:"table"};
const data=(rows:SqlRows["rows"]):SqlRows=>({columns:[],rows,affected:null,truncated:false});

it("finds editor parameters and aliases without touching comments, literals, casts, or dollar bodies",()=>{
  const text="SELECT p.id, :id::bigint, ':literal' FROM public.pages AS p JOIN \"other table\" b ON p.id=b.id -- :skip\n; DO $fn$ BEGIN PERFORM ':x'; END $fn$;";
  expect(parameters(text,"postgres")).toEqual(["id"]);
  expect(bindParameters(text,"postgres",[{name:"id",kind:"text",value:"1' OR true --"}])).toContain("E'1'' OR true --'::bigint");
  expect(queryRelations(text,"postgres")).toEqual([{name:"public.pages",alias:"p"},{name:"other table",alias:"b"}]);
  expect(errorOffset("bad [SQL position 2]","😀1")).toBe(2);
  expect(errorOffset("bad [SQL byte 4]","😀1")).toBe(2);
});

it("reads CSV in chunks with UTF-8, quoted semicolons and a literal NULL marker",async()=>{
  const source=new Blob(['id;title\r\n1;"line;\nvalue"\r\n2;\\N\r\n3;"\\N"\r\n4;""']);
  const rows=[];
  for await (const row of csvRows(source,";","utf-8","\\N"))rows.push(row);
  expect(rows).toEqual([["id","title"],["1","line;\nvalue"],["2",null],["3","\\N"],["4",""]]);
});

it("retains duplicate counts and produces an optimistic update only for unique keyed rows",()=>{
  const changes=compareRows([["1","a"],["2","b"],["2","b"]],[["1","old"],["2","b"]],[0]);
  expect(changes.map(r=>[r.kind,r.sourceCount,r.targetCount])).toEqual([["update",1,1],["duplicate",2,1]]);
  const table={engine:"postgres" as const,object:orders,names:["id","title"],keys:["id"]};
  expect(rowSync(table,changes[0])).toContain('"title" IS NOT DISTINCT FROM E\'old\'');
  expect(rowSync(table,changes[1])).toBe("");
  expect(mapSchema("CREATE TABLE public.a (t text DEFAULT 'public.a');","postgres","public","moved")).toBe('CREATE TABLE "moved".a (t text DEFAULT \'public.a\');');
});

it("generates composite keys and advanced indexes without changing the old defaults",()=>{
  const form=draft("postgres","public");
  Object.assign(form,{name:"fk",column:"a",target:"ref",targetSchema:"public",targetColumn:"x",references:[{local:"b",remote:"y"}],onDelete:"CASCADE",deferred:"DEFERRABLE INITIALLY DEFERRED"});
  expect(design("postgres","foreignKey",form,orders)).toContain('FOREIGN KEY ("a", "b") REFERENCES "public"."ref" ("x", "y") ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED');
  Object.assign(form,{indexMethod:"gin",indexExpression:"to_tsvector('simple', title)",indexPredicate:"id>0"});
  expect(design("postgres","index",form,orders)).toContain("USING gin (to_tsvector('simple', title)) WHERE id>0");
});

it("builds an aggregate across a composite relationship and links to matching rows",()=>{
  const links=joins("postgres",[["fk","public","orders","category","public","products","category"],["fk","public","orders","product","public","products","id"]]);
  const [{link,to}]=links.map(link=>({link,to:link.parent}));
  expect(joinPlan("postgres",orders,[{link,from:orders,to,kind:"LEFT"}],[
    {table:orders,column:"id",aggregate:"COUNT"},{table:to,column:"name",aggregate:""},
  ])).toContain('ON t1."category" = t2."category" AND t1."product" = t2."id"\nGROUP BY t2."name"');
  expect(linkRows("postgres",link,orders,["1","2"],[{name:"category",dataType:null},{name:"product",dataType:null}]))
    .toContain('WHERE "category" = E\'1\' AND "id" = E\'2\'');
});

it("supports routine defaults, PostgreSQL plan hierarchy, privileges and ClickHouse maintenance",()=>{
  expect(routineDeclaration("CREATE FUNCTION f(x numeric(12,2), y text DEFAULT 'x,y') RETURNS integer AS 'SELECT 1'").args)
    .toEqual(["x numeric(12,2)","y text DEFAULT 'x,y'"]);
  expect(planRows("postgres",data([[JSON.stringify([{Plan:{"Node Type":"Hash Join",Plans:[{"Node Type":"Scan","Total Cost":12}]}}])]])).map(n=>n.depth)).toEqual([0,1]);
  const access:AccessChange={action:"policy",role:"reader",member:"",login:true,inherit:true,scope:"TABLE",schema:"public",
    object:orders,right:"SELECT",policy:"reader_policy",using:"id>0",check:"",policyCommand:"SELECT"};
  expect(accessSql(access)).toContain("FOR SELECT TO \"reader\" USING (id>0)");
  expect(mutationSql(orders,"id = 1","title = 'x'",false)).toMatch(/UPDATE title = 'x' WHERE \(id = 1\)/);
  expect(mutationSql(orders,"","",true)).toBe("");
  expect(partitionSql(orders,"DETACH","202501","")).toContain("DETACH PARTITION ID '202501'");
});

it("imports JSON header/row arrays and preserves numeric identifiers stored as XLSX text",async()=>{
  const {fileRows}=await import("./sqlTransfer");
  const {default:writeXlsx}=await import("write-excel-file/browser");
  const values=[["id","text"],["9007199254740993","Пример"]];
  const bytes=await writeXlsx(values).toArrayBuffer();
  for(const [format,file] of [
    ["json",new File([JSON.stringify(values)],"table.json")],
    ["xlsx",new File([bytes],"table.xlsx")],
  ] as const) {
    const rows=[];
    for await(const row of fileRows(file,format,",","utf-8","\\N"))rows.push(row);
    expect(rows).toEqual(values);
  }
});
