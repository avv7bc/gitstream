import type { SqlEngine } from "./sourceTree";
import { quoteValue } from "./sqlTools";

export interface SqlToken {
  text: string;
  start: number;
  end: number;
  kind: "name" | "parameter" | "symbol" | "literal";
}

export function sqlTokens(input: string,engine: SqlEngine): SqlToken[] {
  const tokens:SqlToken[]=[];
  for (let i=0;i<input.length;) {
    const start=i;
    const c=input[i];
    if (/\s/.test(c)) { i++; continue; }
    if (input.startsWith("--",i) || (engine==="clickhouse" && c==="#")) {
      const end=input.indexOf("\n",i);
      i=end<0?input.length:end+1;
      continue;
    }
    if (input.startsWith("/*",i)) {
      let nesting=1;
      i+=2;
      while (i<input.length && nesting) {
        if (input.startsWith("*/",i)) { nesting--; i+=2; }
        else if (engine==="postgres" && input.startsWith("/*",i)) { nesting++; i+=2; }
        else i++;
      }
      continue;
    }
    let kind:SqlToken["kind"]="symbol";
    const tag=engine!=="sqlite" && c==="$" ? input.slice(i).match(/^\$(?:[\p{L}_][\p{L}\d_]*)?\$/u)?.[0] : undefined;
    if (tag) {
      const close=input.indexOf(tag,i+tag.length);
      i=close<0?input.length:close+tag.length;
      kind="literal";
    } else if (c==="'" || c==='"' || (engine!=="postgres" && c==="`") || (engine==="sqlite" && c==="[")) {
      const close=c==="["?"]":c;
      const escaped=engine==="clickhouse" || (c==="'" && engine==="postgres" && /[Ee]/.test(input[i-1] ?? "") && !/[\p{L}\d_]/u.test(input[i-2] ?? ""));
      i++;
      while (i<input.length) {
        if (input[i]==="\\" && escaped) i+=2;
        else if (input[i++]===close) {
          if (c==="[" || input[i]!==close) break;
          i++;
        }
      }
      kind=c==="'"?"literal":"name";
    } else if (c===":" && input[i-1]!==":" && /[a-zA-Z_]/.test(input[i+1] ?? "")) {
      i+=2;
      while (i<input.length && /\w/.test(input[i])) i++;
      kind="parameter";
    } else if (/[\p{L}_]/u.test(c)) {
      i++;
      while (i<input.length && /[\p{L}\d_$]/u.test(input[i])) i++;
      kind="name";
    } else i++;
    tokens.push({text:input.slice(start,i),start,end:i,kind});
  }
  return tokens;
}

export type Parameter={name:string; kind:"text"|"number"|"boolean"|"null"; value:string};

export function parameters(input:string,engine:SqlEngine) {
  return [...new Set(sqlTokens(input,engine).filter(token=>token.kind==="parameter").map(token=>token.text.slice(1)))];
}

export function bindParameters(input:string,engine:SqlEngine,values:Parameter[]) {
  const map=new Map(values.map(value=>[value.name,value]));
  const tokens=sqlTokens(input,engine).filter(token=>token.kind==="parameter");
  let previous=0;
  let output="";
  for (const token of tokens) {
    const bind=map.get(token.text.slice(1));
    if (!bind) throw new Error("Missing parameter "+token.text);
    let value:string;
    switch(bind.kind) {
      case "text": value=quoteValue(engine,bind.value); break;
      case "null": value="NULL"; break;
      case "boolean":
        if (!/^(true|false)$/i.test(bind.value)) throw new Error("Expected TRUE or FALSE for "+token.text);
        value=bind.value.toUpperCase();
        break;
      case "number":
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(bind.value)) throw new Error("Invalid number for "+token.text);
        value=bind.value;
        break;
    }
    output+=input.slice(previous,token.start)+value;
    previous=token.end;
  }
  return output+input.slice(previous);
}

const clauses=new Set(["WHERE","AS","JOIN","INNER","LEFT","RIGHT","FULL","CROSS","ON","GROUP","ORDER","HAVING","LIMIT","OFFSET","WINDOW","UNION","RETURNING","USING","SET","VALUES","FINAL","SAMPLE","PREWHERE","FORMAT"]);
const unquote=(name:string)=> /^["`\[]/.test(name) ? name.slice(1,-1).replaceAll('""','"').replaceAll("``","`") : name;

export function queryRelations(input:string,engine:SqlEngine) {
  const tokens=sqlTokens(input,engine);
  const relations:{name:string; alias?:string}[]=[];
  for (let i=0;i<tokens.length-1;i++) {
    if (!["FROM","JOIN","UPDATE","INTO"].includes(tokens[i].text.toUpperCase()) || tokens[i+1].kind!=="name") continue;
    let j=i+1;
    let name=unquote(tokens[j].text);
    if (tokens[j+1]?.text==="." && tokens[j+2]?.kind==="name") {
      name+="."+unquote(tokens[j+2].text);
      j+=2;
    }
    if (tokens[j+1]?.text==="(") continue;
    if (tokens[j+1]?.text.toUpperCase()==="AS") j++;
    const alias=tokens[j+1]?.kind==="name" && !clauses.has(tokens[j+1].text.toUpperCase()) ? unquote(tokens[j+1].text) : undefined;
    relations.push({name,alias});
  }
  return relations;
}

export function errorOffset(error:unknown,sql:string) {
  const text=String(error);
  const sqlite=text.match(/\[SQL byte (\d+)\]/);
  if (sqlite) return new TextDecoder().decode(new TextEncoder().encode(sql).slice(0,Number(sqlite[1]))).length;
  const position=text.match(/\[SQL position (\d+)\]|at position (\d+)/i);
  if (position) return [...sql].slice(0,Number(position[1] ?? position[2])-1).join("").length;
  return undefined;
}
