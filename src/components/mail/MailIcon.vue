<script setup lang="ts">
// Иконки раздела почты: контур 1.5 на сетке 24, цвет — currentColor.
const PATHS = {
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/>',
  target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/><circle cx="12" cy="12" r="2"/>',
  collapse: '<path d="m6 5 6 5 6-5M6 19l6-5 6 5"/>',
  schema: '<rect x="3" y="3" width="7" height="6" rx="1"/><rect x="14" y="9" width="7" height="5" rx="1"/><rect x="14" y="17" width="7" height="5" rx="1"/><path d="M6 9v10h8m-8-7h8"/>',
  grid: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M3 14h18M10 9v11"/>',
  column: '<rect x="5" y="4" width="14" height="16" rx="1"/><path d="M11 4v16"/>',
  eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  function: '<path d="M3 9h9M6 20l4-15c1-3 3-3 5-2m0 11 6 6m0-6-6 6"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  hash: '<path d="M9 3 5 21M19 3l-4 18M4 9h17M2 15h17"/>',
  type: '<path d="M4 7V4h16v3m-8-3v16m-4 0h8"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7z"/>',
  play: '<path d="m8 5 11 7-11 7z" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor"/>',
  format: '<path d="M4 5h16M8 10h10M8 15h7M4 20h16"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  restore: '<path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  settings: '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6 8.5-6"/>',
  open: '<path d="M3 10v8a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8"/><path d="m3 10 9-6 9 6-9 6Z"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Z"/>',
  sent: '<path d="M21 3 10 14"/><path d="m21 3-7 18-4-7-7-4Z"/>',
  drafts: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  spam: '<path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6Z"/><path d="M12 8v5M12 16v.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  custom: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5Z"/><path d="m3 13 9 5 9-5"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9Z"/>',
  clip: '<path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7"/>',
  reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
  replyAll: '<path d="M8 14 3 9l5-5M12 14 7 9l5-5"/><path d="M7 9h7a6 6 0 0 1 6 6v4"/>',
  forward: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0-6 6v4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.6"/>',
  history: '<path d="M3 5v5h5M3 10a9 9 0 1 1 1.6 7M12 7v5l3 2"/>',
  fetch: '<path d="M12 3v12M7 10l5 5 5-5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  alert: '<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17v.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9a6 6 0 0 1-6 6H6"/>',
  // Git logo by Jason Long (CC BY 3.0), см. README.md.
  repo: '<path fill="currentColor" stroke="none" d="M13.09 23.53C12.49 24.13 11.51 24.13 10.91 23.53L0.47 13.09C-0.13 12.49 -0.13 11.51 0.47 10.91L7.65 3.73L10.38 6.46C10.13 7.12 10.28 7.88 10.8 8.41C10.96 8.57 11.15 8.69 11.34 8.78L11.34 15.43C11.15 15.52 10.96 15.65 10.8 15.81C10.08 16.53 10.08 17.7 10.8 18.42C11.52 19.14 12.69 19.14 13.41 18.42C14.14 17.7 14.14 16.53 13.41 15.81C13.25 15.65 13.07 15.52 12.88 15.43L12.88 8.96L15.38 11.47C15.14 12.12 15.28 12.89 15.81 13.41C16.53 14.14 17.7 14.14 18.42 13.41C19.14 12.69 19.14 11.52 18.42 10.8C17.89 10.28 17.13 10.13 16.47 10.38L13.84 7.75C14.08 7.09 13.94 6.33 13.41 5.8C12.89 5.27 12.12 5.13 11.47 5.37L8.74 2.64L10.91 0.47C11.51 -0.13 12.49 -0.13 13.09 0.47L23.53 10.91C24.13 11.51 24.13 12.49 23.53 13.09Z"/>',
  patch: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M12 9v6M9 12h6M9 18h6"/>',
  external: '<path d="M14 4h6v6M20 4 10 14M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  database: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 4 16 4 16 0v-13M4 12c0 4 16 4 16 0"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 10a4 4 0 0 1-.5 8Z"/>',
  back: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
} as const;
export type MailIconName = keyof typeof PATHS;
// v-html здесь безопасен: выводятся только константы из PATHS.
withDefaults(defineProps<{ name: MailIconName; size?: number; fill?: boolean }>(), { size: 14 });
</script>

<template>
  <svg class="mi" :width="size" :height="size" viewBox="0 0 24 24" :fill="fill ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="PATHS[name]" />
</template>
