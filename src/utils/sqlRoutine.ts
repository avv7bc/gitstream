import { sqlTokens } from "./sqlEditorTools";
export function routineDeclaration(source:string) {
  const tokens=sqlTokens(source,"postgres");
  const open=tokens.findIndex(t=>t.text==="(");
  if (open<0) throw new Error("Missing routine declaration");
  const args:string[]=[];
  let from=tokens[open].end;
  let depth=0;
  let close=0;
  for (const token of tokens.slice(open+1)) {
    if (depth===0 && (token.text==="," || token.text===")")) {
      const arg=source.slice(from,token.start).trim();
      if (arg) args.push(arg);
      from=token.end;
      if (token.text===")") {close=token.start;break;}
    }
    if (token.kind==="symbol" && ["(","["].includes(token.text)) depth++;
    if (token.kind==="symbol" && [")","]"].includes(token.text)) depth--;
  }
  if (!close) throw new Error("Unterminated routine declaration");
  return {prefix:source.slice(0,tokens[open].end),args,suffix:source.slice(close)};
}

export function routineDiff(before:string,after:string) {
  if (before===after) return "";
  const left=before.split("\n"), right=after.split("\n");
  let start=0,end=0;
  while(start<Math.min(left.length,right.length) && left[start]===right[start]) start++;
  while(end<Math.min(left.length,right.length)-start && left[left.length-1-end]===right[right.length-1-end]) end++;
  return [...left.slice(start,left.length-end).map(line=>"- "+line),...right.slice(start,right.length-end).map(line=>"+ "+line)].join("\n");
}
