import { onUnmounted, shallowRef } from "vue";
import type { Edge, Split } from "@/utils/sqlDock";
import { destination, type Drop, type project } from "./sqlDockGeometry";

type Sash = ReturnType<typeof project>["sashes"][number];

export function useSqlDockDrag(move: (id: string, target: string, edge: Edge, index?: number) => void) {
  const drag = shallowRef<{ id: string; x: number; y: number; drop: Drop | null } | null>(null);
  const resizing = shallowRef<Split | null>(null);
  let stop: (() => void) | undefined;

  function track(start: PointerEvent, update: (e: PointerEvent) => void, finish: (commit: boolean) => void) {
    stop?.();
    const el = start.currentTarget as HTMLElement;
    el.setPointerCapture(start.pointerId);
    function end(e?: PointerEvent) {
      if (e && e.pointerId !== start.pointerId) return;
      el.removeEventListener("pointermove", update);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      if (el.hasPointerCapture(start.pointerId)) el.releasePointerCapture(start.pointerId);
      stop = undefined;
      finish(!!e);
    }
    function cancel() { end(); }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    }
    stop = cancel;
    el.addEventListener("pointermove", update);
    el.addEventListener("pointerup", end);
    el.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
  }
  onUnmounted(() => stop?.());

  function startDrag(e: PointerEvent, id: string) {
    if (e.button !== 0 || !e.isPrimary) return;
    track(e, event => {
      const { clientX: x, clientY: y } = event;
      if (!drag.value && Math.hypot(x - e.clientX, y - e.clientY) < 5) return;
      drag.value = { id, x, y, drop: destination(x, y) };
    }, commit => {
      if (!drag.value) return;
      const { drop } = drag.value;
      drag.value = null;
      // После pointerup WebKit посылает click исходной вкладке даже при переносе.
      const suppress = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
      window.addEventListener("click", suppress, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", suppress, true), 0);
      if (commit && drop) move(id, drop.target, drop.edge, drop.index);
    });
  }

  function resize(e: PointerEvent, { node, rect }: Sash) {
    if (e.button !== 0 || !e.isPrimary) return;
    const host = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
    const horizontal = node.axis === "x";
    const size = (horizontal ? host.width * rect.width : host.height * rect.height) / 100;
    const min = Math.min(.45, (horizontal ? 150 : 90) / size);
    const start = node.ratio;
    resizing.value = node;
    track(e, event => {
      const delta = horizontal ? event.clientX - e.clientX : event.clientY - e.clientY;
      node.ratio = Math.max(min, Math.min(1 - min, start + delta / size));
    }, commit => {
      if (!commit) node.ratio = start;
      resizing.value = null;
    });
  }
  return { drag, resizing, startDrag, resize };
}
