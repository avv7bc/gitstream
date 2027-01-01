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
type ToastOptions = Pick<ToastItem, "title" | "text" | "action"> & Partial<Pick<ToastItem, "kind" | "timeout">>;

export function showToast(options: ToastOptions): number {
  logNotice(options.title, [options.text], options.kind === "error");
  return enqueueToast(options);
}

// Тема письма, адресаты и имена вложений не должны попадать в Git output.
export function showMailToast(options: ToastOptions): number {
  return enqueueToast(options);
}

// Ошибки драйверов могут содержать фрагменты SQL и данные подключения.
export { enqueueToast as showSqlToast };

function enqueueToast(options: ToastOptions): number {
  const id = nextId++;
  toasts.value.push({
    id,
    title: options.title,
    text: options.text,
    kind: options.kind ?? "info",
    timeout: options.timeout ?? 6000,
    action: options.action,
  });
  return id;
}

export function dismissToast(id: number) {
  toasts.value = toasts.value.filter((toast) => toast.id !== id);
}

export function useToasts() {
  return { toasts, showToast, dismissToast };
}
