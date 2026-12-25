import { shallowRef, watch, type Ref } from "vue";
import { invoke } from "./useProgress";
import iconUrl from "../../src-tauri/icons/128x128.png";

export const trayBadge = shallowRef<{ count: number; png: string | null }>({ count: 0, png: null });

let baseIcon: HTMLImageElement | undefined;
let stopWatching: (() => void) | undefined;
let closing: Promise<void> | undefined;

// В трее всегда нужен целый значок. Панель задач Windows принимает только метку.
async function badgePng(count: number, overlay = false) {
  if (!count || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (!overlay) {
    if (!baseIcon) {
      baseIcon = new Image();
      baseIcon.src = iconUrl;
    }
    await baseIcon.decode();
    ctx.drawImage(baseIcon, 0, 0, 128, 128);
  }
  const label = String(count);
  const height = overlay ? 128 : 62;
  ctx.font = `bold ${Math.round(height * 0.72)}px sans-serif`;
  const width = Math.min(128, Math.max(height, ctx.measureText(label).width + 16));
  ctx.fillStyle = "#eb4136";
  ctx.beginPath();
  ctx.roundRect(128 - width, 0, width, height, height / 2);
  ctx.fill();
  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, 128 - width / 2, height * 0.54, width - 12);
  return canvas.toDataURL("image/png").split(",")[1];
}

export function watchMailBadge(unread: Ref<number>) {
  if (closing || stopWatching) return;
  stopWatching = watch(unread, async (count, _, onCleanup) => {
    // Чтение последнего письма может опередить декодирование старой иконки.
    let stale = false;
    onCleanup(() => { stale = true; });
    const png = await badgePng(count).catch(() => null);
    if (stale) return;
    if (trayBadge.value.count !== count) trayBadge.value = { count, png };
    const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
    const taskbar = agent.includes("Windows") ? await badgePng(count, true).catch(() => null)
      : agent.includes("Macintosh") ? null : png;
    if (!stale) await invoke("mail_badge", { count, png: taskbar }).catch(() => {});
  }, { immediate: true });
}

export function clearMailBadge() {
  stopWatching?.();
  return closing ??= invoke<void>("mail_clear_badge").catch(() => {});
}
