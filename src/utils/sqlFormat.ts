import { clickhouse, formatDialect, postgresql, sqlite } from "sql-formatter";
import type { SqlEngine } from "./sourceTree";
import { sqlTokens } from "./sqlEditorTools";

const width = 100;

// ClickHouse column names are case-sensitive, but the formatter treats these as DDL keywords.
const keepKeyword = (word: string) => word !== "NAME" && word !== "TYPE";
const dialects = {
  postgres: postgresql,
  sqlite,
  clickhouse: {
    ...clickhouse,
    tokenizerOptions: {
      ...clickhouse.tokenizerOptions,
      reservedKeywords: clickhouse.tokenizerOptions.reservedKeywords.filter(keepKeyword),
      reservedClauses: clickhouse.tokenizerOptions.reservedClauses.filter(keepKeyword),
    },
  },
};

function compact(lines: string[]) {
  const single = lines.map((line, i) => i ? line.trimStart() : line).join(" ");
  if (single.length <= width) return single;

  const result: string[] = [];
  for (const line of lines) {
    const last = result.length - 1;
    const text = line.trimStart();
    if (last >= 0 && result[last].length + 1 + text.length <= width &&
        (line.search(/\S/) > result[last].search(/\S/) || result[last].endsWith(","))) {
      result[last] += " " + text;
    } else {
      result.push(line);
    }
  }
  return result.join("\n");
}

export function formatSql(input: string, engine: SqlEngine) {
  const sql = formatDialect(input, {
    dialect: dialects[engine],
    keywordCase: "upper",
    paramTypes: { named: [":"] },
    expressionWidth: width,
    linesBetweenQueries: 0,
  });

  // Only fold whitespace between tokens. Newlines in strings and after comments must survive.
  const breaks = new Set<number>();
  const tokens = sqlTokens(sql, engine);
  for (let i = 1; i < tokens.length; i++) {
    const previous = tokens[i - 1];
    if (previous.text !== ";" && sql[previous.end] === "\n" &&
        /^\n *$/.test(sql.slice(previous.end, tokens[i].start))) {
      breaks.add(previous.end);
    }
  }
  const output: string[] = [];
  let group: string[] = [];
  let offset = 0;
  for (const line of sql.split("\n")) {
    group.push(line);
    offset += line.length;
    if (!breaks.has(offset)) {
      output.push(compact(group));
      group = [];
    }
    offset++;
  }
  return output.join("\n");
}
