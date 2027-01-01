import type { Component } from "vue";
import type { SkinLayout } from "@/skins/registry";
import ClassicLayout from "./ClassicLayout.vue";
import StagingLayout from "./StagingLayout.vue";
import FocusLayout from "./FocusLayout.vue";

/** Раскладка панелей по полю `layout` скина (src/skins/registry.ts). */
export const LAYOUTS: Record<SkinLayout, Component> = {
  classic: ClassicLayout,
  focus: FocusLayout,
  staging: StagingLayout,
};

/**
 * Действия, которые раскладка (её собственные элементы: рейка, палитра,
 * дорожки коммита…) может попросить у App через событие `action`.
 * App выполняет их теми же обработчиками, что и тулбар.
 */
export type LayoutAction =
  | "commit"         // открыть диалог коммита
  | "discard"        // диалог Discard
  | "push"           // Push в origin (как кнопка тулбара)
  | "pull"           // диалог Pull
  | "fetch"          // Fetch (как кнопка тулбара)
  | "checkout"       // диалог Checkout
  | "stash"          // диалог Stash Save
  | "create-branch"  // Create Branch от HEAD
  | "create-tag"     // Create Tag
  | "settings"       // окно параметров
  | "stats"          // статистика
  | "refresh";       // перечитать состояние репозитория

