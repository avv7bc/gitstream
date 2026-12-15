// Реестр скинов GitStream.
//
// Скин — это визуальный язык интерфейса целиком: палитра (свои светлый и тёмный
// варианты), шрифты, форма панелей, плотность, вид графа и тостов, а для части
// скинов — и раскладка панелей. Тема (`data-theme`) задаёт только цвета и
// работает лишь в скине Default.
//
// Как устроено:
// - на <html> ставятся `data-skin="<id>"` и `data-skin-variant="light|dark"`;
// - стили скина живут в `src/styles/skins/<id>.css`, все правила внутри
//   `:root[data-skin="<id>"]`, поэтому скины не влияют друг на друга и на Default;
// - раскладка выбирается по полю `layout` (компоненты в `src/layouts/`).

import fjordPreview from "./previews/fjord.webp";
import focusPreview from "./previews/focus.webp";
import mossPreview from "./previews/moss.webp";
import riverlinePreview from "./previews/riverline.webp";
import workbenchPreview from "./previews/workbench.webp";
import defaultPreview from "./previews/default.webp";

export type SkinId = "default" | "fjord" | "focus" | "moss" | "riverline" | "workbench";

/** Раскладка панелей. classic — текущая (граф | детали+файлы, diff снизу). */
export type SkinLayout = "classic" | "focus" | "workbench" | "riverline";

/** Вариант скина, который выбирает пользователь. system — по теме ОС. */
export type SkinVariantMode = "system" | "light" | "dark";

export interface SkinDef {
  id: SkinId;
  layout: SkinLayout;
  /** Вариант по умолчанию, пока пользователь не выбрал свой. */
  defaultVariant: SkinVariantMode;
  preview: string;
}

export const SKINS: readonly SkinDef[] = [
  { id: "default", layout: "classic", defaultVariant: "system", preview: defaultPreview },
  { id: "fjord", layout: "classic", defaultVariant: "dark", preview: fjordPreview },
  { id: "focus", layout: "focus", defaultVariant: "dark", preview: focusPreview },
  { id: "moss", layout: "classic", defaultVariant: "dark", preview: mossPreview },
  { id: "riverline", layout: "riverline", defaultVariant: "dark", preview: riverlinePreview },
  { id: "workbench", layout: "workbench", defaultVariant: "light", preview: workbenchPreview },
];

export const DEFAULT_SKIN: SkinId = "default";

export function isSkinId(v: unknown): v is SkinId {
  return typeof v === "string" && SKINS.some((s) => s.id === v);
}

export function getSkin(id: SkinId): SkinDef {
  return SKINS.find((s) => s.id === id) ?? SKINS[0];
}
