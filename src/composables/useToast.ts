import { ref } from "vue";
import { logNotice } from "@/composables/useProgress";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastItem {
  id: number;
  title: string;
  text?: string;
  kind: ToastKind;
  /** Автоскрытие через N мс; 0 — висит, пока не закроют. */
  timeout: number;
  /** Кнопка действия; после нажатия тост закрывается. */
  action?: { label: string; run: () => void };
}

const toasts = ref<ToastItem[]>([]);
let nextId = 1;

/** Простое информационное сообщение в стеке уведомлений (правый нижний угол). */
export function showToast(options: { title: string; text?: string; kind?: ToastKind; timeout?: number; action?: ToastItem["action"] }): number {
  const id = nextId++;
  toasts.value.push({
    id,
    title: options.title,
    text: options.text,
    kind: options.kind ?? "info",
    timeout: options.timeout ?? 6000,
    action: options.action,
  });
  logNotice(options.title, [options.text], options.kind === "error");
  return id;
}

export function dismissToast(id: number) {
  toasts.value = toasts.value.filter((toast) => toast.id !== id);
}

export function useToasts() {
  return { toasts, showToast, dismissToast };
}
