import type { SqlEngine } from "./sourceTree";

export interface Step { sql: string; command: string }

export function splitScript(input: string, engine: SqlEngine): Step[] {
  const result: Step[] = [];
  let start = 0, i = 0, depth = 0, trigger = false;
  const words: string[] = [];
  function finish() {
    const sql = input.slice(start,i).trim();
    if (sql && words.length) result.push({ sql, command: words.join(" ") });
    start = i;
    depth = 0;
    trigger = false;
    words.length = 0;
  }
  while (i < input.length) {
    const c = input[i], next = input[i+1];
    if ((c === "-" && next === "-") || (engine === "clickhouse" && c === "#")) {
      while (i < input.length && input[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      let nesting = 1;
      i += 2;
      while (nesting && i < input.length) {
        if (input.startsWith("*/",i)) { nesting--; i += 2; }
        else if (engine === "postgres" && input.startsWith("/*",i)) { nesting++; i += 2; }
        else i++;
      }
      if (nesting) throw new SyntaxError("/* … */");
    } else if (c === "'" || c === '"' || (c === "`" && engine !== "postgres") || (c === "[" && engine === "sqlite")) {
      const close = c === "[" ? "]" : c;
      const escapes = engine === "clickhouse" || (engine === "postgres" && c === "'" && /[Ee]/.test(input[i-1] ?? ""));
      i++;
      for (;;) {
        if (i >= input.length) throw new SyntaxError(c + " … " + close);
        if (input[i] === "\\" && escapes) i += 2;
        else if (input[i++] === close) {
          if (input[i] !== close || c === "[") break;
          i++;
        }
      }
    } else if (c === "$" && engine !== "sqlite") {
      const tag = input.slice(i).match(/^\$(?:[\p{L}_][\p{L}\d_]*)?\$/u)?.[0];
      if (!tag) { i++; continue; }
      const end = input.indexOf(tag,i+tag.length);
      if (end < 0) throw new SyntaxError(tag + " … " + tag);
      i = end + tag.length;
    } else if (/[\p{L}_]/u.test(c)) {
      const pos = i++;
      while (i < input.length && /[\p{L}\d_$]/u.test(input[i])) i++;
      const word = input.slice(pos,i).toUpperCase();
      if (words.length < 5) words.push(word);
      if (engine === "sqlite" && /^CREATE (TEMP(?:ORARY)? )?TRIGGER$/.test(words.join(" "))) trigger = true;
      if (trigger && (word === "BEGIN" || word === "CASE")) depth++;
      if (trigger && word === "END" && depth) depth--;
    } else {
      i++;
      if (c === ";" && !depth) finish();
    }
  }
  if (depth) throw new SyntaxError("BEGIN … END");
  finish();
  return result;
}

export function transactionState(active: boolean, command: string) {
  if (/^(BEGIN|START TRANSACTION|SAVEPOINT)\b/.test(command)) return true;
  if (/^ROLLBACK(?: (?:TRANSACTION|WORK))? TO\b/.test(command)) return active;
  if (/^(COMMIT|END|ROLLBACK|ABORT)\b/.test(command)) return command.includes("AND CHAIN");
  return active;
}
