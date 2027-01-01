import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { getSkin, isSkinId } from "@/skins/registry";

const stored = new Map<string, string>();
const attributes = new Map<string, string>();
let listeners: ((event: { matches: boolean }) => void)[];

beforeEach(() => {
  vi.resetModules();
  stored.clear();
  attributes.clear();
  listeners = [];
  vi.stubGlobal("document", { documentElement: { setAttribute: attributes.set.bind(attributes) } });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  vi.stubGlobal("window", {
    location: { search: "" },
    matchMedia: () => ({
      matches: false,
      addEventListener: (_: string, listener: typeof listeners[number]) => listeners.push(listener),
    }),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("registers GitComet with its own layout and follows the OS until overridden", async () => {
  expect(isSkinId("gitcomet")).toBe(true);
  expect(getSkin("gitcomet").preview).toBeTruthy();
  const { useSkin } = await import("./useSkin");
  await import("./useTheme");
  const { skin, variantMode, layout } = useSkin();
  expect(skin.value).toBe("graphite");
  skin.value = "gitcomet";
  await nextTick();
  expect(layout.value).toBe("gitcomet");
  expect(stored.get("gitstream-skin")).toBe("gitcomet");
  expect(attributes.get("data-skin-variant")).toBe("light");
  listeners.forEach(listener => listener({ matches: true }));
  await nextTick();
  expect(attributes.get("data-theme")).toBe("dark");
  variantMode.value = "light";
  await nextTick();
  skin.value = "graphite";
  await nextTick();
  expect(attributes.get("data-theme")).toBe("dark");
  skin.value = "gitcomet";
  await nextTick();
  expect(attributes.get("data-skin-variant")).toBe("light");
  expect(stored.get("gitstream-skin-variant:gitcomet")).toBe("light");
});

it.each(["light", "dark"])("applies saved GitComet %s at startup", async variant => {
  stored.set("gitstream-skin", "gitcomet");
  stored.set("gitstream-skin-variant:gitcomet", variant);
  await import("./useTheme");
  expect(attributes.get("data-skin")).toBe("gitcomet");
  expect(attributes.get("data-theme")).toBe(variant);
  expect(attributes.get("data-skin-variant")).toBe(variant);
});

it("falls back to Graphite when the stored skin is no longer available", async () => {
  stored.set("gitstream-skin", "fjord");
  stored.set("gitstream-skin-variant:fjord", "light");
  await import("./useTheme");
  expect(isSkinId("fjord")).toBe(false);
  expect(attributes.get("data-skin")).toBe("graphite");
  expect(attributes.get("data-skin-variant")).toBe("dark");
});
