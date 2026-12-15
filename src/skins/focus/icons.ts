// Иконки скина Focus (штриховые 16×16, как в макете). Разметка — статические
// константы, пользовательские данные сюда не попадают.
export const ICONS = {
  repo: '<path d="M3.5 2.5h8.5a.5.5 0 0 1 .5.5v10H4.5a1 1 0 0 1-1-1z"/><path d="M3.5 11h9M6 2.5v4l1-.8 1 .8v-4"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 3-7 2.2-7 4.5"/>',
  tag: '<path d="M2.5 2.5h5.2l6 6-5.2 5.2-6-6z"/><circle cx="5.5" cy="5.5" r=".9"/>',
  stash: '<rect x="2.5" y="3" width="11" height="3" rx="1"/><path d="M3.5 6v6.5h9V6M6.5 8.5h3"/>',
  remote: '<path d="M4.5 12.5a3 3 0 0 1-.3-6 4 4 0 0 1 7.7 1 2.5 2.5 0 0 1-.4 5z"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>',
  sliders: '<path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6"/><circle cx="10" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/>',
  pull: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  push: '<path d="M8 13.5v-8M4.5 9 8 5.5 11.5 9M3 2.5h10"/>',
  fetch: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3"/>',
  commit: '<circle cx="8" cy="8" r="2.6"/><path d="M1.5 8h3.9M10.6 8h3.9"/>',
  chev: '<path d="m4.5 6 3.5 3.5L11.5 6"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  file: '<path d="M4 1.5h5l3.5 3.5v9.5H4z"/><path d="M9 1.5V5h3.5"/>',
  expand: '<path d="m4.5 10 3.5-3.5 3.5 3.5"/>',
  collapse: '<path d="m4.5 6 3.5 3.5L11.5 6"/>',
  sidebar: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M6 2.5v11"/>',
  terminal: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="m4.5 6 2 2-2 2M8.5 10.5h3"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  layers: '<path d="m8 2 6 3-6 3-6-3z"/><path d="m2 8 6 3 6-3M2 11l6 3 6-3"/>',
  chart: '<path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5"/>',
  sync: '<path d="M3 6.5A5 5 0 0 1 12.2 5M13 9.5A5 5 0 0 1 3.8 11"/><path d="M12.5 2.5v2.7H9.8M3.5 13.5v-2.7h2.7"/>',
  checkout: '<path d="M4 2.5v11M4 8h5l3-3M12 5v3H9"/>',
} as const;

export type FxIconName = keyof typeof ICONS;
