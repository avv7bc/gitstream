import type { SqlRows } from "@/composables/useSqlSources";

type Rows = SqlRows["rows"];
export interface ResultColumns {
  signature: string;
  hidden: number[];
  pinned?: number;
}

export type CellFilter = { index: number; value: string | null; exclude: boolean };

type Sort = { index: number; descending: boolean };
const natural = new Intl.Collator(undefined, { numeric: true });

function columnComparator(rows: Rows, index: number) {
  // Compare significant digits without rounding DECIMAL or 64-bit IDs to JS numbers.
  const numbers = new Map<string, { sign: number; power: number; digits: string }>();
  for (const row of rows) {
    const value = row[index];
    if (value === null || numbers.has(value)) continue;
    const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value);
    if (!match) return natural.compare;
    const [, prefix, whole, fraction = "", exponent = "0"] = match;
    const significant = (whole + fraction).replace(/^0+/, "");
    const sign = !significant ? 0 : prefix === "-" ? -1 : 1;
    const power = significant.length - fraction.length + Number(exponent);
    numbers.set(value, { sign, power, digits: significant.replace(/0+$/, "") });
  }
  return (a: string, b: string) => {
    const left = numbers.get(a)!;
    const right = numbers.get(b)!;
    if (left.sign !== right.sign) return left.sign - right.sign;
    const digits = left.digits === right.digits ? 0 : left.digits < right.digits ? -1 : 1;
    return left.sign * (left.power - right.power || digits);
  };
}

export function visibleSqlRows(rows: Rows, filter: string, sort: Sort | null, cells: CellFilter[] = []): Rows {
  const match = filter.trim().toLocaleLowerCase();
  const filtered = match || cells.length ? rows.filter(row =>
    (!match || row.some(cell => cell?.toLocaleLowerCase().includes(match)))
    && cells.every(({ index, value, exclude }) => (row[index] === value) !== exclude)
  ) : rows;
  if (!sort) return filtered;
  const { index, descending } = sort;
  const compare = columnComparator(filtered, index);
  const sorted = filtered === rows ? rows.slice() : filtered;
  return sorted.sort((a, b) => {
    const left = a[index], right = b[index];
    const order = left === right ? 0 : left === null ? -1 : right === null ? 1 : compare(left, right);
    return descending ? -order : order;
  });
}

export const nullMarkers = ["\\N", "NULL"] as const;

export function sqlCsv(header: string[], rows: Rows, marker: string = nullMarkers[0]) {
  return [header, ...rows].map(row => row.map(value =>
    value === null ? marker : '"' + value.replaceAll('"', '""') + '"').join(",")).join("\r\n");
}
