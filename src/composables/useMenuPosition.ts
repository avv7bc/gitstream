import { ref, watch, type Ref } from "vue";

// Размер зависит от пунктов меню, шрифта и активного скина.
export function useMenuPosition(position: Ref<{ x: number; y: number } | null>) {
  const menuElement = ref<HTMLElement | null>(null);
  watch(position, menu => {
    const el = menuElement.value;
    if (!menu || !el) return;
    menu.x = Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4));
    menu.y = Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4));
  }, { flush: "post" });
  return menuElement;
}
