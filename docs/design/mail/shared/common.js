/* GitStream Mail — общие хелперы прототипов.
   Подключение: <script src="shared/mock.js"></script><script src="shared/common.js"></script>
   Экспортирует window.GS = { icon, esc, h, $, $$, avatar, fmtDate, fmtTime, menu, closeMenu,
                              toast, dialog, closeDialog, setTheme, toggleTheme, protoNav, colorFor } */
(function () {
  "use strict";

  // ---------- иконки (stroke 1.5, viewBox 24) ----------
  const P = {
    repo: '<path d="M4 19V5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2Zm0 0a2 2 0 0 0 2 2h13"/><path d="M8 7h7"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    "folder-open": '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1"/><path d="M3 18l2.5-7h16L19 18a1.5 1.5 0 0 1-1.4 1H4.4A1.4 1.4 0 0 1 3 18Z"/>',
    "chev-r": '<path d="m9 6 6 6-6 6"/>',
    "chev-d": '<path d="m6 9 6 6 6-6"/>',
    "chev-l": '<path d="m15 6-6 6 6 6"/>',
    "chev-u": '<path d="m6 15 6-6 6 6"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6 8.5-6"/>',
    "mail-open": '<path d="M3 10v8a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8"/><path d="m3 10 9-6 9 6-9 6Z"/>',
    inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Z"/>',
    send: '<path d="M21 3 10 14"/><path d="m21 3-7 18-4-7-7-4Z"/>',
    draft: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 17h5"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9Z"/>',
    label: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9Z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
    clip: '<path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7"/>',
    reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
    "reply-all": '<path d="M8 14 3 9l5-5"/><path d="M12 14 7 9l5-5"/><path d="M7 9h7a6 6 0 0 1 6 6v4"/>',
    forward: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0-6 6v4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    "more-v": '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>',
    branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9a6 6 0 0 1-6 6H6"/>',
    commit: '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
    tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9Z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
    stash: '<rect x="4" y="4" width="16" height="6" rx="1"/><rect x="4" y="14" width="16" height="6" rx="1"/>',
    pull: '<path d="M12 4v13"/><path d="m6 12 6 6 6-6"/><path d="M5 21h14"/>',
    push: '<path d="M12 20V7"/><path d="m6 12 6-6 6 6"/><path d="M5 3h14"/>',
    fetch: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    alert: '<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17v.5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20a7 7 0 0 1 14 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M22 20a7 7 0 0 0-4-6.3"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
    spam: '<path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6Z"/><path d="M12 8v5M12 16v.5"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    pr: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/><path d="M6 7v10"/><path d="M18 17V9a3 3 0 0 0-3-3h-4"/><path d="m13 3-3 3 3 3"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    "eye-off": '<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5Z"/><path d="m3 13 9 5 9-5"/>',
    git: '<circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="5" r="1.8"/><circle cx="17.5" cy="12" r="1.8"/><path d="M12 6.8v3M13.8 12h1.9"/><path d="M12 14.2V20"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/>',
    download: '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>',
    snooze: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6M19 3l3 3"/>',
    bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7Zm0 7h7a3.5 3.5 0 0 1 0 7H7Z"/>',
    italic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
    "list-ul": '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
    sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z"/>',
    google: '<path d="M21 12.2c0-.7-.1-1.3-.2-1.9H12v3.6h5a4.3 4.3 0 0 1-1.9 2.8v2.3h3A9 9 0 0 0 21 12.2Z"/><path d="M12 21a8.9 8.9 0 0 0 6.1-2.2l-3-2.3a5.5 5.5 0 0 1-8.2-2.9H3.8v2.4A9 9 0 0 0 12 21Z"/><path d="M6.9 13.6a5.4 5.4 0 0 1 0-3.4V7.8H3.8a9 9 0 0 0 0 8.1Z"/><path d="M12 6.6a4.9 4.9 0 0 1 3.4 1.3l2.6-2.6A8.7 8.7 0 0 0 12 3a9 9 0 0 0-8.2 4.8l3.1 2.4A5.4 5.4 0 0 1 12 6.6Z"/>',
    plug: '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v3a6 6 0 0 1-12 0Z"/><path d="M12 17v5"/>',
    sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
    columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
    cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 10a4 4 0 0 1-.5 8Z"/>',
    patch: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M12 9v6M9 12h6M9 18h6"/>',
  };
  function icon(name, cls) {
    const p = P[name] || P.info;
    return `<svg class="i ${cls || ""}" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
  }

  // ---------- DOM ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  /** h`<div>${x}</div>` -> HTMLElement (первый узел) */
  function h(strings, ...vals) {
    const t = document.createElement("template");
    t.innerHTML = strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ""), "").trim();
    return t.content.firstElementChild;
  }

  // ---------- цвета / аватары ----------
  const PALETTE = ["#5b9bff", "#4cc38a", "#b392f0", "#e8b85a", "#4fc1c9", "#f0955a", "#f2707a", "#8a93a6"];
  function colorFor(str) {
    let x = 0;
    for (const ch of String(str)) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[x % PALETTE.length];
  }
  function initials(name) {
    const parts = String(name).replace(/[<>@].*$/, "").trim().split(/[\s._-]+/).filter(Boolean);
    return ((parts[0] || "?")[0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
  }
  function avatar(nameOrPerson, cls) {
    const p = typeof nameOrPerson === "string" ? { name: nameOrPerson } : nameOrPerson;
    const bg = p.color || colorFor(p.email || p.name);
    return `<span class="av ${cls || ""}" style="background:${bg}" title="${esc(p.name)}${p.email ? " &lt;" + esc(p.email) + "&gt;" : ""}">${esc(p.initials || initials(p.name))}</span>`;
  }

  // ---------- даты (мок-«сейчас» = 22 дек 2026, 14:30) ----------
  const NOW = new Date(2026, 11, 22, 14, 30);
  const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const DOW = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  const pad = (n) => String(n).padStart(2, "0");
  function fmtTime(d) { d = new Date(d); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  /** компактно для списков: 14:05 / вчера / пн / 12 дек / 12.03.25 */
  function fmtDate(d) {
    d = new Date(d);
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(NOW) - day(d)) / 86400000);
    if (diff === 0) return fmtTime(d);
    if (diff === 1) return "вчера";
    if (diff < 7) return DOW[d.getDay()];
    if (d.getFullYear() === NOW.getFullYear()) return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
  }
  /** полностью: 22 дек 2026, 14:05 */
  function fmtFull(d) { d = new Date(d); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${fmtTime(d)}`; }
  /** группа для разделителей списка: «Сегодня» / «Вчера» / «На этой неделе» / «Ранее в декабре» / «Ноябрь» */
  function dateGroup(d) {
    d = new Date(d);
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(NOW) - day(d)) / 86400000);
    if (diff === 0) return "Сегодня";
    if (diff === 1) return "Вчера";
    if (diff < 7) return "На этой неделе";
    if (d.getMonth() === NOW.getMonth() && d.getFullYear() === NOW.getFullYear()) return "Ранее в этом месяце";
    return ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"][d.getMonth()];
  }

  // ---------- контекстное меню ----------
  let menuEl = null;
  /** items: [{label, icon, kbd, danger, onClick} | "-" | {header}] */
  function menu(x, y, items) {
    closeMenu();
    menuEl = document.createElement("div");
    menuEl.className = "menu";
    for (const it of items) {
      if (it === "-") { menuEl.appendChild(h`<div class="ms"></div>`); continue; }
      if (it.header) { menuEl.appendChild(h`<div class="mh">${esc(it.header)}</div>`); continue; }
      const el = h`<div class="mi ${it.danger ? "danger" : ""}">${it.icon ? icon(it.icon) : '<span style="width:14px"></span>'}<span>${esc(it.label)}</span>${it.kbd ? `<span class="k">${esc(it.kbd)}</span>` : ""}</div>`;
      el.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); it.onClick && it.onClick(); });
      menuEl.appendChild(el);
    }
    document.body.appendChild(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = Math.min(x, innerWidth - r.width - 6) + "px";
    menuEl.style.top = Math.min(y, innerHeight - r.height - 6) + "px";
  }
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  document.addEventListener("mousedown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });

  // ---------- тосты ----------
  /** action: {label, onClick} — кнопка внутри тоста («Отменить», «Открыть») */
  function toast(title, text, kind = "ok", ms = 3500, action = null) {
    let host = $(".toasts");
    if (!host) { host = h`<div class="toasts"></div>`; document.body.appendChild(host); }
    const ic = { ok: "check", warn: "alert", er: "alert", inf: "info" }[kind] || "info";
    const el = h`<div class="toast"><span class="${kind}">${icon(ic, "s16")}</span><div class="grow"><div class="tt">${esc(title)}</div>${text ? `<div class="sec">${esc(text)}</div>` : ""}</div><button class="btn g ib sm">${icon("x", "s12")}</button></div>`;
    el.querySelector("button").onclick = () => el.remove();
    if (action) {
      const b = h`<button class="btn sm" style="margin-top:6px">${esc(action.label)}</button>`;
      b.onclick = () => { el.remove(); action.onClick(); };
      el.querySelector(".grow").appendChild(b);
    }
    host.appendChild(el);
    if (ms) setTimeout(() => el.remove(), ms);
    return el;
  }

  // ---------- диалоги ----------
  const dlgStack = [];
  /** dialog({title, sub, body(HTMLElement|string), footer(HTMLElement|string), width}) -> {root, dlg, close} */
  function dialog(opts) {
    const ovl = h`<div class="ovl"><div class="dlg" style="${opts.width ? "width:" + opts.width + "px" : ""}">
      <div class="dlg-h">${opts.icon ? icon(opts.icon, "s16") : ""}<span>${esc(opts.title || "")}</span>${opts.sub ? `<span class="sub">${esc(opts.sub)}</span>` : ""}<span class="grow"></span><button class="btn g ib sm" data-x>${icon("x")}</button></div>
      <div class="dlg-b"></div>
      <div class="dlg-f"></div></div></div>`;
    const b = ovl.querySelector(".dlg-b"), f = ovl.querySelector(".dlg-f");
    if (typeof opts.body === "string") b.innerHTML = opts.body; else if (opts.body) b.appendChild(opts.body);
    if (opts.footer === false) f.remove(); else if (typeof opts.footer === "string") f.innerHTML = opts.footer; else if (opts.footer) f.appendChild(opts.footer);
    if (opts.noPad) b.style.padding = "0";
    const api = { root: ovl, dlg: ovl.firstElementChild, body: b, foot: f, close: () => closeDialog(api) };
    ovl.querySelector("[data-x]").onclick = api.close;
    ovl.addEventListener("mousedown", (e) => { if (e.target === ovl && !opts.modal) api.close(); });
    document.body.appendChild(ovl);
    dlgStack.push(api);
    const first = ovl.querySelector("input,textarea"); if (first) setTimeout(() => first.focus(), 30);
    return api;
  }
  function closeDialog(api) {
    api = api || dlgStack[dlgStack.length - 1];
    if (!api) return;
    api.root.remove();
    const i = dlgStack.indexOf(api); if (i >= 0) dlgStack.splice(i, 1);
    api.onClose && api.onClose();
  }
  document.addEventListener("keydown", (e) => {
    // preventDefault — сигнал обработчикам ниже: Esc уже закрыл верхнее окно
    if (e.key === "Escape") { if (menuEl) { closeMenu(); e.preventDefault(); } else if (dlgStack.length) { closeDialog(); e.preventDefault(); } }
  });

  // ---------- тема ----------
  function setTheme(t) { document.documentElement.dataset.theme = t; localStorage.setItem("gs-mail-theme", t); const b = $("[data-theme-btn]"); if (b) b.innerHTML = icon(t === "light" ? "moon" : "sun"); }
  function toggleTheme() { setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"); }
  setTheme(new URLSearchParams(location.search).get("theme") || localStorage.getItem("gs-mail-theme") || "dark");

  // ---------- навигатор между прототипами ----------
  /** Полоса прототипа над окном приложения: к списку | A..E | суть варианта | тема. Не часть интерфейса GitStream. */
  const VARIANTS = {
    a: ["Привычные панели", "Почта занимает те же места, что граф, детали и diff"],
    b: ["Почтовый клиент справа", "Дерево общее, всё остальное отдано почте"],
    c: ["Единая лента", "Письма всех учёток в одном потоке с фильтрами"],
    d: ["Переписка как граф", "Письма нарисованы линиями, как коммиты"],
    e: ["Источники и вкладки", "Git и почта переключаются, письма и репозитории открыты вкладками"],
  };
  function protoNav(cur) {
    const nav = h`<nav class="proto-nav" aria-label="Варианты прототипа">
      <a href="index.html" title="Все варианты">${icon("grid")} Все варианты</a>
      ${Object.keys(VARIANTS).map((k) => `<a href="variant-${k}.html" class="${k === cur ? "on" : ""}" title="${VARIANTS[k][0]}">${k.toUpperCase()}</a>`).join("")}
      <b>${VARIANTS[cur][0]}</b><span class="trunc">${VARIANTS[cur][1]}</span><span class="grow"></span>
      <button data-theme-btn title="Светлая или тёмная тема" aria-label="Сменить тему">${icon(document.documentElement.dataset.theme === "light" ? "moon" : "sun")}</button>
    </nav>`;
    nav.querySelector("[data-theme-btn]").onclick = toggleTheme;
    document.body.prepend(nav);
  }

  window.GS = { icon, ICONS: P, esc, h, $, $$, colorFor, initials, avatar, NOW, fmtTime, fmtDate, fmtFull, dateGroup, menu, closeMenu, toast, dialog, closeDialog, setTheme, toggleTheme, protoNav, VARIANTS };
})();
