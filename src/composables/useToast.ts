import { ref, watch } from "vue";
import { logNotice } from "@/composables/useProgress";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastItem {
  id: number;
  title: string;
  text?: string;
  kind: ToastKind;
  /** Автоскрытие через N мс; 0 — висит, пока не закроют. */
  timeout: number;
  action?: { label: string; run: () => void; keepOpen?: boolean };
  icon?: "download";
  progress?: {
    label: string;
    percent: number | null;
    transfer?: { done: number; total: number; bytesPerSecond: number | null };
  };
  onClose?: () => void;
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
  const toast = toasts.value.find(item => item.id === id);
  if (!toast) return;
  toasts.value = toasts.value.filter(item => item.id !== id);
  toast.onClose?.();
}

function runToastAction(toast: ToastItem) {
  if (!toast.action) return;
  toast.action.run();
  if (!toast.action.keepOpen) dismissToast(toast.id);
}

// Смена этапа операции не должна перемещать карточку в стеке или перезапускать анимацию.
export function trackToast(source: () => Omit<ToastItem, "id" | "timeout"> | null) {
  const id = nextId++;
  const stop = watch(source, options => {
    const index = toasts.value.findIndex(item => item.id === id);
    if (!options) {
      if (index >= 0) toasts.value.splice(index, 1);
      return;
    }
    const item = { ...options, id, timeout: 0 };
    if (index < 0) toasts.value.push(item);
    else toasts.value[index] = item;
  }, { immediate: true });
  return () => {
    stop();
    toasts.value = toasts.value.filter(item => item.id !== id);
  };
}

export function useToasts() {
  return { toasts, showToast, dismissToast, runToastAction };
}
