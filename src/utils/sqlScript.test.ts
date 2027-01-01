import { expect,it } from "vitest";
import { splitScript,transactionState } from "./sqlScript";
import { firstPage,pageSql } from "./sqlPage";
import { alterFields,alterPlan } from "./sqlAlter";
import { gridChanges } from "./sqlData";

const table = {schema:"main",name:"orders",kind:"table"};

it("keeps procedural bodies, nested comments, and quoted semicolons together",()=>{
  const steps = splitScript("-- comment;\n CREATE FUNCTION f() RETURNS void AS $fn$ BEGIN PERFORM ';'; END; $fn$ LANGUAGE plpgsql; /* nested /* ; */ */ SELECT 'a'';b'; -- trailing","postgres");
  expect(steps.map(s=>s.command.split(" ")[0])).toEqual(["CREATE","SELECT"]);
  expect(splitScript("CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET x=CASE WHEN x THEN 1 ELSE 0 END; SELECT 1; END; SELECT 2;","sqlite")).toHaveLength(2);
  expect(splitScript("SELECT 'a;'; SELECT 2;","clickhouse")).toHaveLength(2);
  expect(()=>splitScript("DELETE FROM a; SELECT $$oops","postgres")).toThrow();
  expect(transactionState(true,"ROLLBACK TO SP")).toBe(true);
  expect(transactionState(true,"ROLLBACK")).toBe(false);
});

it.each(["sqlite", "postgres", "clickhouse"] as const)("opens %s table previews on the first 100 rows", engine => {
  const page = firstPage(["id"]);
  expect(pageSql(engine, table, page)).toBe('SELECT * FROM "main"."orders" ORDER BY "id" LIMIT 100 OFFSET 0;');
  expect(pageSql(engine, table)).toBe('SELECT * FROM "main"."orders" LIMIT 100 OFFSET 0;');
});

it("quotes column filters and adds unique tie breakers to server order",()=>{
  const page=firstPage(["id"]);
  page.filters.push({name:'a"b',value:"' OR 1=1 --"});
  page.sort.push({name:"qty",desc:true},{name:"status",desc:false});
  page.index=3;
  const sql=pageSql("postgres",table,page);
  expect(sql).toContain('"a""b"');
  expect(sql).toContain("E''' OR 1=1 --'");
  expect(sql).toContain('ORDER BY "qty" DESC, "status" ASC, "id" LIMIT 100 OFFSET 300');
  expect(pageSql("clickhouse",table,page,true)).not.toContain("LIMIT");
});

it("targets the new column name, flags destructive changes and rejects duplicates",()=>{
  const fields=alterFields("postgres",{columns:[],rows:[["qty","integer","t",null,"f"],["id","text","f",null,"t"]],truncated:false,affected:null});
  fields[0].name="amount";
  fields[0].type="bigint";
  fields[1].removed=true;
  const plan=alterPlan("postgres",table,fields);
  expect(plan?.risk).toBe(true);
  expect(plan?.sql).toContain('ALTER COLUMN "amount" TYPE bigint;');
  expect(plan?.sql).toContain('DROP COLUMN "id";');
  fields[1].removed=false;
  fields[1].name="amount";
  expect(alterPlan("postgres",table,fields)).toBeUndefined();
});

it("groups edits, inserts with defaults, and guarded deletes without modifying unchanged rows",()=>{
  const sql=gridChanges({data:{object:table,engine:"sqlite",names:["id","qty"],keys:["id"]},rows:[
    {original:["1","2"],values:["1","3"],remove:false},
    {original:["2",null],values:["2",null],remove:true},
    {original:["3",null],values:["3",null],remove:false},
    {values:[undefined,"5"],remove:false},
  ]});
  expect(splitScript(sql,"sqlite").map(s=>s.command.split(" ")[0])).toEqual(["UPDATE","DELETE","INSERT"]);
  expect(sql).toContain('"qty" IS NULL');
});
