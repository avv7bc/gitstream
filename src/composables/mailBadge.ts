import { watch, type Ref } from "vue";
import { invoke } from "./useProgress";
import iconUrl from "../../src-tauri/icons/128x128.png";

let baseIcon: HTMLImageElement | undefined;
let stopWatching: (() => void) | undefined;
let closing: Promise<void> | undefined;

// Windows накладывает отдельную метку, в Linux нужен значок окна целиком.
async function badgePng(count: number) {
  if (!count || typeof document === "undefined" || navigator.userAgent.includes("Macintosh")) return null;
  const overlay = navigator.userAgent.includes("Windows");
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
    if (!stale) await invoke("mail_badge", { count, png }).catch(() => {});
  }, { immediate: true });
}

export function clearMailBadge() {
  stopWatching?.();
  return closing ??= invoke<void>("mail_clear_badge").catch(() => {});
}
