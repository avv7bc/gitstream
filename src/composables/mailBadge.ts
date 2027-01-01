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
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const { actualBoundingBoxLeft, actualBoundingBoxRight, actualBoundingBoxAscent, actualBoundingBoxDescent } = ctx.measureText(label);
  const inkWidth = actualBoundingBoxLeft + actualBoundingBoxRight;
  const width = Math.min(128, Math.max(height, inkWidth + 16));
  ctx.fillStyle = "#eb4136";
  ctx.beginPath();
  ctx.roundRect(128 - width, 0, width, height, height / 2);
  ctx.fill();
  ctx.fillStyle = "white";
  // Центр видимой цифры может не совпадать с центром её шрифтовой ячейки.
  ctx.translate(128 - width / 2, height / 2);
  ctx.scale(Math.min(1, (width - 12) / inkWidth), 1);
  ctx.fillText(label, (actualBoundingBoxLeft - actualBoundingBoxRight) / 2,
    (actualBoundingBoxAscent - actualBoundingBoxDescent) / 2);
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
