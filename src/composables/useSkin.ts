import { computed, ref, watch } from "vue";
import {
  DEFAULT_SKIN,
  getSkin,
  isSkinId,
  type SkinId,
  type SkinLayout,
  type SkinVariantMode,
} from "@/skins/registry";

// Выбранный скин и его вариант (светлый/тёмный/системный).
// Хранится в localStorage, как и тема: значение нужно синхронно при старте,
// чтобы первый кадр сразу рисовался в нужном скине, без мигания Default.

const SKIN_KEY = "gitstream-skin";
const VARIANT_KEY_PREFIX = "gitstream-skin-variant:";

const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage недоступен — выбор живёт до перезапуска */
  }
}

function isVariantMode(v: unknown): v is SkinVariantMode {
  return v === "system" || v === "light" || v === "dark";
}

/** `?skin=<id>&variant=<light|dark>` в URL — для превью и скриншотов (только dev). */
function urlOverride(): { skin?: SkinId; variant?: SkinVariantMode } {
  try {
    const p = new URLSearchParams(window.location.search);
    const s = p.get("skin");
    const v = p.get("variant");
    return {
      skin: isSkinId(s) ? s : undefined,
      variant: isVariantMode(v) ? v : undefined,
    };
  } catch {
    return {};
  }
}

// Только в dev: в production-сборке параметр URL не влияет на выбор скина.
const override: ReturnType<typeof urlOverride> = import.meta.env.DEV ? urlOverride() : {};

function loadSkin(): SkinId {
  if (override.skin) return override.skin;
  const v = readStorage(SKIN_KEY);
  return isSkinId(v) ? v : DEFAULT_SKIN;
}

function loadVariant(id: SkinId): SkinVariantMode {
  if (override.variant && override.skin === id) return override.variant;
  const v = readStorage(VARIANT_KEY_PREFIX + id);
  return isVariantMode(v) ? v : getSkin(id).defaultVariant;
}

const skin = ref<SkinId>(loadSkin());
const variantMode = ref<SkinVariantMode>(loadVariant(skin.value));
const systemDark = ref<boolean>(mediaQuery.matches);

/** Итоговый вариант после разрешения system → light/dark. */
const resolvedVariant = computed<"light" | "dark">(() => {
  if (variantMode.value === "system") return systemDark.value ? "dark" : "light";
  return variantMode.value;
});

const layout = computed<SkinLayout>(() => getSkin(skin.value).layout);
const isDefaultSkin = computed(() => skin.value === DEFAULT_SKIN);

function apply() {
  const root = document.documentElement;
  root.setAttribute("data-skin", skin.value);
  root.setAttribute("data-skin-variant", resolvedVariant.value);
}

apply();

watch(skin, (id) => {
  if (!override.skin) writeStorage(SKIN_KEY, id);
  // У каждого скина свой запомненный вариант.
  variantMode.value = loadVariant(id);
  apply();
});

watch(variantMode, (v) => {
  if (!(override.variant && override.skin === skin.value)) {
    writeStorage(VARIANT_KEY_PREFIX + skin.value, v);
  }
  apply();
});

mediaQuery.addEventListener("change", (e) => {
  systemDark.value = e.matches;
  apply();
});

export function useSkin() {
  return { skin, variantMode, resolvedVariant, layout, isDefaultSkin };
}
