import { ref, watch } from "vue";
import { useSkin } from "@/composables/useSkin";

export type ThemeMode = "system" | "light" | "dark" | "material" | "materiallight" | "smartgit" | "catppuccin" | "latte" | "solarized" | "githublight" | "dracula" | "sublime" | "github";

const STORAGE_KEY = "gitstream-theme";
const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
const lightThemes = new Set<ThemeMode>(["light", "materiallight", "latte", "solarized", "githublight"]);

function loadMode(): ThemeMode {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === "light" || v === "dark" || v === "material" || v === "materiallight" || v === "smartgit" || v === "catppuccin" || v === "latte" || v === "solarized" || v === "githublight" || v === "dracula" || v === "sublime" || v === "github" || v === "system" ? (v as ThemeMode) : "system";
}

const mode = ref<ThemeMode>(loadMode());

function resolve(m: ThemeMode): "light" | "dark" | "material" | "materiallight" | "smartgit" | "catppuccin" | "latte" | "solarized" | "githublight" | "dracula" | "sublime" | "github" {
  if (m === "system") return mediaQuery.matches ? "dark" : "light";
  return m;
}

const { isDefaultSkin, resolvedVariant } = useSkin();

// Темы работают только в скине Default. В остальных скинах палитру задаёт сам
// скин, а data-theme ставится в базовый light/dark по варианту скина — чтобы
// правила, завязанные на тёмную/светлую тему (например, mark.hl), совпадали.
function apply() {
  const theme = isDefaultSkin.value ? resolve(mode.value) : resolvedVariant.value;
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-skin-variant", lightThemes.has(theme) ? "light" : "dark");
}

apply();

watch(mode, (m) => {
  localStorage.setItem(STORAGE_KEY, m);
  apply();
});

watch([isDefaultSkin, resolvedVariant], () => apply());

mediaQuery.addEventListener("change", () => {
  if (mode.value === "system") apply();
});

export function useTheme() {
  return { mode };
}
