import type { SqlRows } from "@/composables/useSqlSources";
import type { SqlEngine } from "./sourceTree";
import { identifier,qualified } from "./sqlStudio";
import { quoteValue } from "./sqlTools";
import type { SqlObject } from "@/composables/useSqlSources";

export type TextRow=(string|null)[];
export type SendRead=(sql:string)=>Promise<SqlRows>;

export async function* csvRows(file:Blob,delimiter:string,encoding:string,marker:string,check=()=>{}) {
  if (delimiter.length!==1 || /[\r\n"]/.test(delimiter)) throw new Error("Invalid CSV delimiter");
  const stream=file.stream().getReader();
  const decoder=new TextDecoder(encoding,{fatal:true});
  let row:TextRow[]=[],current:TextRow=[],field="",quoted=false,closing=false,skipLf=false,quotedField=false;
  const cell=()=>{
    if (current.length>=2000) throw new RangeError("CSV has too many columns");
    current.push(!quotedField && field===marker?null:field);
    field="";quotedField=false;closing=false;
  };
  function flush() {cell();row.push(current);current=[];}
  try {
    for (;;) {
      check();
      const chunk=await stream.read();
      for (const char of decoder.decode(chunk.value,{stream:!chunk.done})) {
        if (skipLf) {skipLf=false;if(char==="\n")continue;}
        if (quoted) {
          if (char==='"') {quoted=false;closing=true;}
          else field+=char;
        } else if (char===delimiter) cell();
        else if (char==="\n" || char==="\r") {flush();skipLf=char==="\r";}
        else if (char==='"' && closing) {field+='"';quoted=true;closing=false;}
        else if (closing) throw new Error("Unexpected text after a CSV quote");
        else if (char==='"') {
          if(field) throw new Error("Unexpected quote in CSV value");
          quoted=true;quotedField=true;
        } else field+=char;
        if (field.length>1024*1024) throw new RangeError("CSV cell exceeds 1 MiB");
      }
      for(const value of row) yield value;
      row=[];
      if(chunk.done) break;
    }
    if(quoted)throw new Error("Unterminated quoted CSV value");
    if(current.length||field||quotedField) {cell();yield current;}
  } finally {await stream.cancel().catch(()=>undefined);stream.releaseLock();}
}

function cell(value:unknown):string|null {
  if (value==null) return null;
  if (typeof value==="string") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value==="object") return JSON.stringify(value);
  return String(value);
}

export async function* fileRows(file:File,format:string,delimiter:string,encoding:string,marker:string,check?:()=>void):AsyncGenerator<TextRow> {
  if(format==="csv") {yield* csvRows(file,delimiter,encoding,marker,check);return;}
  if(file.size>32*1024*1024)throw new RangeError("JSON and XLSX import limit is 32 MiB");
  if(format==="json") {
    const data:unknown=JSON.parse(new TextDecoder(encoding,{fatal:true}).decode(await file.arrayBuffer()));
    if(!Array.isArray(data) || !data.length)throw new Error("Expected an array of objects or a header and rows");
    if(data.every(row=>Array.isArray(row))) {
      for(const row of data) yield row.map(cell);
    } else {
      if(!data.every(row=>row && typeof row==="object" && !Array.isArray(row))) throw new Error("Expected JSON objects");
      const headers=[...new Set(data.flatMap(row=>Object.keys(row)))];
      yield headers;
      for(const row of data) yield headers.map(column=>cell(Object.prototype.hasOwnProperty.call(row,column)?row[column]:null));
    }
  } else {
    const {readSheet}=await import("read-excel-file/browser");
    const rows=await readSheet(file,1,{parseNumber:String});
    for(const row of rows) yield row.map(cell);
  }
}

export function insertRowsSql(engine:SqlEngine,table:SqlObject,columns:string[],rows:TextRow[]) {
  if (!columns.length || new Set(columns).size!==columns.length || rows.some(row=>row.length!==columns.length)) throw new Error("Invalid column mapping");
  return `INSERT INTO ${qualified(engine,table)} (${columns.map(c=>identifier(engine,c)).join(", ")}) VALUES\n${rows.map(row=>"("+row.map(c=>quoteValue(engine,c)).join(", ")+")").join(",\n")};`;
}

export async function* readPages(select:string,engine:SqlEngine,send:SendRead,check:()=>void,order:string[]=[]) {
  const size=500;
  let offset=0;
  let limit=size;
  for(;;) {
    check();
    const columns=order.length?" ORDER BY "+order.map(name=>identifier(engine,name)).join(", "):"";
    const page=await send(`SELECT * FROM (\n${select.trim().replace(/;\s*$/,"")}\n) AS gitstream_rows${columns} LIMIT ${limit} OFFSET ${offset}`);
    if(page.truncated) {
      if(limit===1) throw new Error("A row exceeds the response limit");
      limit=Math.max(1,Math.floor(limit/2));
      continue;
    }
    yield page;
    if(page.rows.length<limit) break;
    offset+=page.rows.length;
  }
}
