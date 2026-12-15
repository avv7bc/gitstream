import type { Component, InjectionKey } from "vue";
import type { SkinLayout } from "@/skins/registry";
import ClassicLayout from "./ClassicLayout.vue";
import FocusLayout from "./FocusLayout.vue";
import WorkbenchLayout from "./WorkbenchLayout.vue";
import RiverlineLayout from "./RiverlineLayout.vue";

/** Раскладка панелей по полю `layout` скина (src/skins/registry.ts). */
export const LAYOUTS: Record<SkinLayout, Component> = {
  classic: ClassicLayout,
  focus: FocusLayout,
  workbench: WorkbenchLayout,
  riverline: RiverlineLayout,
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

/** API графа коммитов для раскладок (provide в App.vue → inject в раскладке). */
export interface GraphApi {
  /** Открыть контекстное меню коммита в точке экрана. */
  openContextMenu(oid: string, x: number, y: number): void;
  /** Фокус на списке коммитов (клавиатурная навигация). */
  focus(): void;
}
export const GRAPH_API: InjectionKey<GraphApi> = Symbol("gitstream-graph-api");

/**
 * Хуки раскладки (provide в App.vue → inject в раскладке). Раскладка может
 * перехватить общие запросы App своими элементами; обработчик возвращает true,
 * если запрос обработан, — тогда App не делает действие по умолчанию.
 * Регистрировать в onMounted, снимать (null) в onUnmounted.
 */
export interface LayoutHooks {
  /** Запрос коммита (Ctrl+K, кнопка Commit тулбара, двойной клик по Working Tree). */
  setCommitHandler(fn: (() => boolean) | null): void;
  /** Вернуть фокус на основную навигацию раскладки (после reword/squash и т.п.). */
  setFocusHandler(fn: (() => boolean) | null): void;
}
export const LAYOUT_HOOKS: InjectionKey<LayoutHooks> = Symbol("gitstream-layout-hooks");
