import { shallowReactive } from "vue";
import { useI18n } from "./useI18n";
import type { SqlRows } from "./useSqlSources";
import { showSqlToast, type ToastKind } from "./useToast";

interface SqlEvent {
  title: string;
  text?: string;
  kind?: ToastKind;
  summary?: string;
}

export interface SqlLogEntry extends SqlEvent {
  id: number;
  time: number;
  kind: ToastKind;
}

// Driver errors may contain SQL or connection details. Keep them in memory per source.
const logs = new Map<string, SqlLogEntry[]>();
const maxEntries = 200;
let nextId = 1;

export function useSqlLog(sourceId: string) {
  const { i18n } = useI18n();
  const entries = logs.get(sourceId) ?? shallowReactive<SqlLogEntry[]>([]);
  logs.set(sourceId, entries);

  function record(event: SqlEvent) {
    entries.unshift({ ...event, kind: event.kind ?? "info", id: nextId++, time: Date.now() });
    if (entries.length > maxEntries) entries.length = maxEntries;
  }

  function notify(event: SqlEvent) {
    record(event);
    showSqlToast(event);
  }

  function queryResult(result: SqlRows, elapsed: number) {
    const t = i18n.value.sql;
    const count = result.columns.length
      ? t.rows.replace("{n}", String(result.rows.length) + (result.truncated ? "+" : ""))
      : result.affected !== null ? t.affected.replace("{n}", String(result.affected)) : "";
    const duration = t.duration.replace("{n}", String(Math.round(elapsed)));
    const summary = count ? count + " · " + duration : duration;
    if (result.truncated) notify({ kind: "warning", title: t.limited, summary });
    else if (!count) notify({ kind: "success", title: t.complete, summary });
    else record({ kind: "success", title: t.complete, summary });
  }

  function clear() {
    entries.length = 0;
  }

  return { entries, record, notify, queryResult, clear };
}

export function forgetSqlLog(sourceId: string) {
  logs.delete(sourceId);
}
