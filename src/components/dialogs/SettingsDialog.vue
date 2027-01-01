<script setup lang="ts">
import { ref, computed, watch, onMounted } from "vue";
import { useDialogGeometry, resizeDirs } from "@/composables/useDialogGeometry";
import { useTheme, type ThemeMode } from "@/composables/useTheme";
import { isVariantMode, useSkin } from "@/composables/useSkin";
import { SKINS } from "@/skins/registry";
import { backgroundFetchIntervals, useSettings } from "@/composables/useSettings";
import { useMail } from "@/composables/useMail";
import SettingsTransfer from "./SettingsTransfer.vue";
import UpdatePanel from "../UpdatePanel.vue";
import MailPreferences from "@/components/mail/MailPreferences.vue";
import { useI18n } from "@/composables/useI18n";
import { invoke } from "@/composables/useProgress";

const emit = defineEmits<{ close: [] }>();

const { geom, onTitleMouseDown, onResizeStart } = useDialogGeometry("gitstream-settings-geom");
onMounted(() => {
  invoke<string[]>("list_system_fonts").then((fonts) => { systemFonts.value = fonts; }).catch(() => {});
});

const { mode } = useTheme();
const { skin, variantMode, resolvedVariant, isDefaultSkin } = useSkin();

const colorMode = computed<ThemeMode>({
  get: () => isDefaultSkin.value ? mode.value : variantMode.value,
  set: (value) => {
    if (isDefaultSkin.value) mode.value = value;
    else if (isVariantMode(value)) variantMode.value = value;
  },
});

const variantOptions = computed(() => [
  { value: "system" as const, label: i18n.value.settings.variantSystem },
  { value: "light" as const, label: i18n.value.settings.variantLight },
  { value: "dark" as const, label: i18n.value.settings.variantDark },
]);
const { networkTimeoutSecs, backgroundFetchMinutes, closeToTray, workbenchFontFamily, workbenchFontSize, editorFontFamily, editorFontSize, scheduleSave } = useSettings();
const { i18n, locale, setLocale } = useI18n();

const systemFonts = ref<string[]>([]);

const timeoutOptions = [5, 10, 15, 20, 25, 30, 60];
const wbFontSizes = Array.from({ length: 10 }, (_, i) => i + 11); // 11..20
const edFontSizes = Array.from({ length: 15 }, (_, i) => i + 10); // 10..24

const defaultThemes = computed(() => [
  { value: "material" as const, label: i18n.value.settings.themeMaterial },
  { value: "materiallight" as const, label: i18n.value.settings.themeMaterialLight },
  { value: "smartgit" as const, label: i18n.value.settings.themeSmartgit },
  { value: "catppuccin" as const, label: i18n.value.settings.themeCatppuccin },
  { value: "latte" as const, label: i18n.value.settings.themeLatte },
  { value: "solarized" as const, label: i18n.value.settings.themeSolarized },
  { value: "githublight" as const, label: i18n.value.settings.themeGithubLight },
  { value: "dracula" as const, label: i18n.value.settings.themeDracula },
  { value: "sublime" as const, label: i18n.value.settings.themeSublime },
  { value: "github" as const, label: i18n.value.settings.themeGithub },
]);

const { mailActive, wizardOpen, settingsAccount } = useMail();
const activeCategory = ref(mailActive.value ? "mail" : "appearance");
const search = ref("");

const categories = computed(() => [
  { id: "appearance", label: i18n.value.settings.catAppearance },
  { id: "network", label: i18n.value.settings.catNetwork },
  { id: "mail", label: i18n.value.mail.title },
  { id: "updates", label: i18n.value.update.title },
  { id: "transfer", label: i18n.value.transfer.title },
]);

interface SettingItem {
  id: string;
  category: string;
  label: string;
  description: string;
  keywords?: string;
}

const mailItems = computed(() => {
  const m = i18n.value.mail;
  const p = m.preferences;
  return [
    { id: "mail-sync", label: p.sync, description: p.syncHint, keywords: [p.auto, p.interval, p.startup, p.background, p.days, p.idle, p.cache, p.offline, p.attachments, p.full, m.notify] },
    { id: "mail-accounts", label: p.accounts, description: p.accountHint, keywords: [m.addAccount, "imap", "smtp"] },
    { id: "mail-reading", label: p.reading, description: "", keywords: [p.markRead, p.delay, p.threaded, p.format, p.plain, p.density, "html"] },
    { id: "mail-images", label: p.images, description: p.privacy, keywords: [m.showImages, p.exceptions] },
  ].map(item => ({ ...item, category: "mail", keywords: [m.title, "email", ...item.keywords].join(" ") }));
});

const settingItems = computed((): SettingItem[] => [
  {
    id: "language",
    category: "appearance",
    label: i18n.value.settings.language,
    description: i18n.value.settings.languageDesc,
  },
  {
    id: "close-to-tray",
    category: "appearance",
    label: i18n.value.settings.closeToTray,
    description: i18n.value.settings.closeToTrayDesc,
    keywords: "tray close exit крестик закрыть выход",
  },
  {
    id: "color-theme",
    category: "appearance",
    label: i18n.value.settings.colorThemeLabel,
    description: i18n.value.settings.colorThemeDesc,
  },
  {
    id: "skin",
    category: "appearance",
    label: i18n.value.settings.skinLabel,
    description: i18n.value.settings.skinDesc,
  },
  {
    id: "workbench-font-family",
    category: "appearance",
    label: i18n.value.settings.wbFontFamilyLabel,
    description: i18n.value.settings.wbFontFamilyDesc,
  },
  {
    id: "workbench-font-size",
    category: "appearance",
    label: i18n.value.settings.wbFontSizeLabel,
    description: i18n.value.settings.wbFontSizeDesc,
  },
  {
    id: "editor-font-family",
    category: "appearance",
    label: i18n.value.settings.edFontFamilyLabel,
    description: i18n.value.settings.edFontFamilyDesc,
  },
  {
    id: "editor-font-size",
    category: "appearance",
    label: i18n.value.settings.edFontSizeLabel,
    description: i18n.value.settings.edFontSizeDesc,
  },
  {
    id: "network-timeout",
    category: "network",
    label: i18n.value.settings.netTimeoutLabel,
    description: i18n.value.settings.netTimeoutDesc,
  },
  {
    id: "background-fetch",
    category: "network",
    label: i18n.value.settings.backgroundFetch,
    description: i18n.value.settings.backgroundFetchDescription,
  },
  {
    id: "updates",
    category: "updates",
    label: "GitStream",
    description: "",
    keywords: [i18n.value.update.title, i18n.value.update.check, i18n.value.update.changelog].join(" "),
  },
  {
    id: "transfer",
    category: "transfer",
    label: i18n.value.transfer.file,
    description: i18n.value.transfer.scope,
    keywords: Object.values(i18n.value.transfer).join(" "),
  },
  ...mailItems.value,
]);

const filteredSettings = computed(() => {
  const q = search.value.trim().toLowerCase();
  return settingItems.value.filter((s) => {
    if (s.category !== activeCategory.value && q === "") return s.category === activeCategory.value;
    if (q) {
      const hay = `${s.label} ${s.description} ${s.keywords ?? ""}`.toLowerCase();
      return hay.includes(q);
    }
    return s.category === activeCategory.value;
  });
});

const activeCategoryLabel = computed(
  () => categories.value.find((c) => c.id === activeCategory.value)?.label ?? ""
);

watch(locale, () => scheduleSave());
</script>

<template>
  <div v-show="!wizardOpen && !settingsAccount" class="modal-overlay" @mousedown.self="emit('close')">
    <div
      class="vs-settings"
      :style="{
        left: geom.x + 'px',
        top: geom.y + 'px',
        width: geom.w + 'px',
        height: geom.h + 'px',
      }"
      @mousedown.stop
    >
      <div v-for="dir in resizeDirs" :key="dir" class="dialog-resize" :class="'rh-' + dir" @mousedown="onResizeStart($event, dir)" />

      <!-- Title bar -->
      <div class="vs-titlebar" @mousedown="onTitleMouseDown">
        <div class="vs-title">
          <span>{{ i18n.settings.title }}</span>
        </div>
        <div class="vs-title-actions">
          <button class="vs-icon-btn close" @click="emit('close')" title="Close">
            <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
          </button>
        </div>
      </div>

      <!-- Search -->
      <div class="vs-search-row">
        <div class="vs-search">
          <input
            v-model="search"
            type="text"
            :placeholder="i18n.settings.searchPlaceholder"
          />
          <div class="vs-search-actions">
            <button class="vs-icon-btn sm" tabindex="-1" :title="i18n.settings.clearFilter">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3 3l10 10M13 3L3 13"/></svg>
            </button>
            <button class="vs-icon-btn sm" tabindex="-1" :title="i18n.settings.filter">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 3h12l-5 6v5l-2-1V9z"/></svg>
            </button>
          </div>
        </div>
      </div>

      <!-- Body -->
      <div class="vs-body">
        <!-- Sidebar categories -->
        <aside class="vs-sidebar">
          <div
            v-for="cat in categories"
            :key="cat.id"
            class="vs-cat"
            :class="{ active: activeCategory === cat.id }"
            @click="activeCategory = cat.id; search = ''"
          >
            <svg class="chev" width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M5 3l6 5-6 5z"/></svg>
            <span>{{ cat.label }}</span>
          </div>
        </aside>

        <!-- Settings content -->
        <main :key="activeCategory" class="vs-content">
          <h2 class="vs-section-title">{{ activeCategoryLabel }}</h2>

          <div v-if="filteredSettings.length === 0" class="vs-empty">
            {{ i18n.settings.emptyCategory }}
          </div>

          <div
            v-for="s in filteredSettings"
            :key="s.id"
            class="vs-setting"
          >
            <label v-if="s.id === 'close-to-tray'" class="vs-setting-header vs-setting-label">
              <input v-model="closeToTray" type="checkbox" />
              {{ s.label }}
            </label>
            <div v-else-if="s.id !== 'updates'" class="vs-setting-header">
              <span class="vs-setting-label">{{ s.label }}</span>
            </div>
            <div v-if="s.description" class="vs-setting-desc">{{ s.description }}</div>
            <SettingsTransfer v-if="s.id === 'transfer'" />
            <UpdatePanel v-if="s.id === 'updates'" />
            <MailPreferences v-if="s.category === 'mail'" :section="s.id" />

            <div v-if="s.id === 'language'" class="vs-setting-control">
              <select
                :value="locale"
                @change="setLocale(($event.target as HTMLSelectElement).value as 'ru' | 'en')"
                class="vs-select"
              >
                <option value="ru">{{ i18n.settings.langRu }}</option>
                <option value="en">{{ i18n.settings.langEn }}</option>
              </select>
            </div>
            <div v-if="s.id === 'color-theme'" class="vs-setting-control">
              <select v-model="colorMode" class="vs-select" :aria-label="s.label">
                <option v-for="v in variantOptions" :key="v.value" :value="v.value">{{ v.label }}</option>
                <optgroup v-if="isDefaultSkin" :label="i18n.settings.defaultThemesLabel">
                  <option v-for="t in defaultThemes" :key="t.value" :value="t.value">{{ t.label }}</option>
                </optgroup>
              </select>
            </div>
            <div v-if="s.id === 'skin'" class="vs-setting-control skin-picker" role="radiogroup" :aria-label="s.label">
              <button
                v-for="sk in SKINS"
                :key="sk.id"
                type="button"
                role="radio"
                class="skin-card"
                :class="{ active: skin === sk.id }"
                :aria-checked="skin === sk.id"
                @click="skin = sk.id"
              >
                <img class="skin-preview" :src="resolvedVariant === 'light' && sk.lightPreview ? sk.lightPreview : sk.preview"
                  alt="" draggable="false" />
                <span class="skin-name">{{ i18n.settings.skins[sk.id].name }}</span>
                <span class="skin-desc">{{ i18n.settings.skins[sk.id].desc }}</span>
              </button>
            </div>
            <div v-if="s.id === 'workbench-font-family'" class="vs-setting-control">
              <select v-model="workbenchFontFamily" class="vs-select">
                <option value="">{{ i18n.settings.fontFromSkin }}</option>
                <option v-for="f in systemFonts" :key="f" :value="f">{{ f }}</option>
              </select>
            </div>
            <div v-if="s.id === 'workbench-font-size'" class="vs-setting-control">
              <select v-model.number="workbenchFontSize" class="vs-select vs-select-narrow">
                <option v-for="n in wbFontSizes" :key="n" :value="n">{{ n }} {{ i18n.settings.px }}</option>
              </select>
            </div>
            <div v-if="s.id === 'editor-font-family'" class="vs-setting-control">
              <select v-model="editorFontFamily" class="vs-select">
                <option value="">{{ i18n.settings.fontFromSkin }}</option>
                <option v-for="f in systemFonts" :key="f" :value="f">{{ f }}</option>
              </select>
            </div>
            <div v-if="s.id === 'editor-font-size'" class="vs-setting-control">
              <select v-model.number="editorFontSize" class="vs-select vs-select-narrow">
                <option v-for="n in edFontSizes" :key="n" :value="n">{{ n }} {{ i18n.settings.px }}</option>
              </select>
            </div>
            <div v-if="s.id === 'network-timeout'" class="vs-setting-control">
              <select v-model.number="networkTimeoutSecs" class="vs-select">
                <option v-for="t in timeoutOptions" :key="t" :value="t">{{ t }} {{ i18n.settings.sec }}</option>
              </select>
            </div>
            <div v-if="s.id === 'background-fetch'" class="vs-setting-control">
              <select v-model.number="backgroundFetchMinutes" class="vs-select" :aria-label="s.label">
                <option v-for="minutes in backgroundFetchIntervals" :key="minutes" :value="minutes">
                  {{ minutes ? `${minutes} ${i18n.settings.minutes}` : i18n.settings.fetchOnOpen }}
                </option>
              </select>
            </div>
          </div>
        </main>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  z-index: 150;
}

.vs-settings {
  position: absolute;
  background: var(--bg-primary);
  color: var(--text-primary);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55);
  font-family: var(--font-sans);
  min-width: 480px;
  min-height: 320px;
}

/* Title bar */
.vs-titlebar {
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 6px 0 12px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
  cursor: move;
}
.vs-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  flex: 1;
}
.vs-title-actions {
  display: flex;
  gap: 0;
}
.vs-icon-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: var(--text-secondary);
  border-radius: var(--radius);
  cursor: pointer;
}
.vs-icon-btn.sm {
  width: 22px;
  height: 22px;
}
.vs-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.vs-icon-btn.close:hover {
  background: var(--red);
  color: #fff;
}

/* Search row */
.vs-search-row {
  padding: 12px 16px 8px;
  background: var(--bg-primary);
  border-bottom: 1px solid var(--border-subtle);
}
.vs-search {
  position: relative;
  display: flex;
  align-items: center;
  background: var(--bg-tertiary);
  border: 1px solid color-mix(in srgb, var(--border-subtle) 45%, transparent);
  border-radius: var(--radius);
  padding: 0 4px 0 0;
}
.vs-search input {
  flex: 1;
  background: transparent;
  border: none;
  color: var(--text-primary);
  padding: 6px 10px;
  font-size: var(--font-size-sm);
  outline: none;
}
.vs-search-actions {
  display: flex;
  gap: 2px;
  padding-right: 4px;
}

/* Body */
.vs-body {
  flex: 1;
  display: flex;
  min-height: 0;
}

/* Sidebar */
.vs-sidebar {
  width: 240px;
  flex-shrink: 0;
  background: var(--bg-primary);
  border-right: 1px solid var(--border-subtle);
  overflow-y: auto;
  padding: 8px 0;
}
.vs-cat {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px 5px 14px;
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
}
.vs-cat .chev {
  color: var(--text-muted);
  flex-shrink: 0;
  opacity: 0;
}
.vs-cat:hover {
  background: var(--bg-hover);
}
.vs-cat.active {
  background: var(--bg-active);
  color: var(--text-primary);
  font-weight: 600;
}
.vs-cat.active .chev {
  opacity: 1;
  color: var(--accent);
}

/* Content */
.vs-content {
  flex: 1;
  overflow-y: auto;
  padding: 24px 40px;
}
.vs-section-title {
  font-size: 22px;
  font-weight: 400;
  color: var(--text-primary);
  margin-bottom: 24px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}
.vs-empty {
  color: var(--text-muted);
  font-size: var(--font-size-sm);
  padding: 12px 0;
}

.vs-setting {
  margin-bottom: 28px;
  max-width: 760px;
}
.vs-setting-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.vs-setting-label {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-primary);
}
.vs-setting-desc {
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  margin-bottom: 10px;
  line-height: 1.5;
}
.vs-setting-control {
  margin-top: 4px;
}
/* ---- Skin picker ---- */
.skin-picker {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 12px;
  max-width: 820px;
}
.skin-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-primary);
  color: var(--text-primary);
}
.skin-card:hover {
  border-color: var(--text-muted);
}
.skin-card.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.skin-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.skin-preview {
  display: block;
  width: 100%;
  aspect-ratio: 8 / 5;
  object-fit: cover;
  object-position: top left;
  border-radius: var(--radius);
  border: 1px solid var(--border-subtle);
  margin-bottom: 4px;
}
.skin-name {
  font-weight: 600;
  font-size: var(--font-size-sm);
}
.skin-desc {
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
  line-height: 1.35;
}
</style>
