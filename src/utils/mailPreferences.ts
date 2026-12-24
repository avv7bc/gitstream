export const mailIntervals = [1, 2, 5, 10, 15, 30, 60];
export const readDelays = [0, 1, 2, 3, 5, 10, 30];
export const fullSyncHours = [6, 12, 24, 48, 168];
export const cacheSizes = [64, 128, 256, 512, 1024, 2048, 4096, 8192];
export const syncWindows = [30, 90, 365] as const;

export interface MailSchedule {
  minutes?: number;
  startup?: boolean;
  background?: boolean;
}

export interface MailPreferences {
  density: "cozy" | "compact";
  context: boolean;
  auto: boolean;
  minutes: number;
  startup: boolean;
  background: boolean;
  days: typeof syncWindows[number];
  notify: boolean;
  markRead: boolean;
  delay: number;
  html: boolean;
  threaded: boolean;
  images: "ask" | "always";
  imagesVersion: 1;
  trusted: string[];
  schedules: Record<string, MailSchedule>;
  idle: boolean;
  fullHours: number;
  cacheMb: number;
  offline: boolean;
  attachments: boolean;
  intervals: Record<string, Record<string, number>>;
}

export function parseMailPreferences(raw: string | null): MailPreferences {
  let p: Partial<MailPreferences> = { images: "ask", imagesVersion: 1 };
  try {
    const saved = JSON.parse(raw ?? "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) p = saved;
  } catch { /* keep images blocked */ }
  const schedules: Record<string, MailSchedule> = {};
  for (const [id, s] of Object.entries(p.schedules ?? {})) {
    if (!s || typeof s !== "object" || id === "__proto__") continue;
    schedules[id] = {
      minutes: s.minutes === 0 || mailIntervals.includes(s.minutes ?? -1) ? s.minutes : undefined,
      startup: typeof s.startup === "boolean" ? s.startup : undefined,
      background: typeof s.background === "boolean" ? s.background : undefined,
    };
  }
  const intervals = Object.fromEntries(Object.entries(p.intervals ?? {}).filter(([, value]) =>
    value && typeof value === "object").map(([id, value]) => [id, Object.fromEntries(
      Object.entries(value).filter(([, minutes]) => minutes === 0 || mailIntervals.includes(minutes)),
    )]));
  return {
    intervals,
    idle: p.idle === true,
    fullHours: fullSyncHours.find(n => n === p.fullHours) ?? 24,
    cacheMb: cacheSizes.find(n => n === p.cacheMb) ?? 512,
    offline: p.offline === true,
    attachments: p.attachments === true,
    density: p.density === "compact" ? "compact" : "cozy",
    context: p.context !== false,
    auto: p.auto !== false,
    minutes: p.minutes && mailIntervals.includes(p.minutes) ? p.minutes : 5,
    startup: p.startup !== false,
    background: p.background !== false,
    days: syncWindows.find(d => d === p.days) ?? 90,
    notify: p.notify !== false,
    markRead: p.markRead !== false,
    delay: readDelays.includes(p.delay ?? -1) ? p.delay! : 0,
    html: p.html !== false,
    threaded: p.threaded !== false,
    // Older versions saved "ask" even when users had never changed the image setting.
    images: p.images === undefined || p.images === "always" ||
      (p.images === "ask" && p.imagesVersion === undefined) ? "always" : "ask",
    imagesVersion: 1,
    trusted: Array.isArray(p.trusted) ? p.trusted.filter(s => typeof s === "string" && s.length > 0) : [],
    schedules,
  };
}

export function scheduleFor(p: MailPreferences, id: string) {
  const local = p.schedules[id];
  return {
    minutes: p.auto ? local?.minutes ?? p.minutes : 0,
    startup: local?.startup ?? p.startup,
    background: local?.background ?? p.background,
  };
}
