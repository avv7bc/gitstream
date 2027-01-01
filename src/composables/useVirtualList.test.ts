import { afterEach, expect, it, vi } from "vitest";
import { ref, shallowRef } from "vue";
import { useVirtualList } from "./useVirtualList";

const hooks = vi.hoisted(() => ({ mount: vi.fn(), unmount: vi.fn() }));
vi.mock("vue", async importOriginal => ({
  ...await importOriginal<typeof import("vue")>(),
  onMounted: hooks.mount,
  onBeforeUnmount: hooks.unmount,
}));

afterEach(() => vi.unstubAllGlobals());

it("fills the diff when a hidden pane opens or expands without scrolling", () => {
  const panel = { clientHeight: 0, scrollTop: 0, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const disconnect = vi.fn();
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe(element: unknown) { expect(element).toBe(panel); }
    disconnect = disconnect;
  });

  const list = useVirtualList(ref(Array.from({ length: 100 }, (_, i) => i)), shallowRef(panel as unknown as HTMLElement));
  hooks.mount.mock.calls[0][0]();
  panel.clientHeight = 400;
  resize();
  const split = list.visibleItems.value.length;
  panel.clientHeight = 800;
  resize();
  expect(list.visibleItems.value.length).toBe(split + 20);
  expect(list.paddingBottom.value + list.visibleItems.value.length * 20).toBe(list.totalHeight.value);

  hooks.unmount.mock.calls[0][0]();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(panel.removeEventListener).toHaveBeenCalledWith("scroll", resize);
});
