export const GRAPH_ROW_HEIGHT = 24;
const OVERSCAN_ROWS = 14;

export function commitRow(commitIndex: number, worktreeIndex: number) {
  return commitIndex + Number(worktreeIndex >= 0 && commitIndex >= worktreeIndex);
}

export function visibleGraphRows(scrollTop: number, viewportHeight: number, count: number) {
  const first = Math.max(0, Math.min(count, Math.floor(scrollTop / GRAPH_ROW_HEIGHT)));
  const last = Math.min(count, Math.ceil((scrollTop + viewportHeight) / GRAPH_ROW_HEIGHT));
  return {
    start: Math.max(0, first - OVERSCAN_ROWS),
    end: Math.min(count, last + OVERSCAN_ROWS),
  };
}
