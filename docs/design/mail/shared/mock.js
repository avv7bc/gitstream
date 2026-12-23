/* GitStream Mail — моковые данные прототипов. «Сейчас» = 22 дек 2026, 14:30.
   window.GS_MOCK = { me, providers, tree, repos, accounts, people, messages, commitsBy, files, at }
   Все лица/адреса вымышленные. */
(function () {
  "use strict";
  const D = (day, hh, mm) => new Date(2026, 11, day, hh, mm).toISOString(); // декабрь 2026
  const N = (day, hh, mm) => new Date(2026, 10, day, hh, mm).toISOString(); // ноябрь 2026

  // Все домены — зарезервированный .example, реальных адресов здесь нет.
  const at = (user, domain) => user + "@" + domain + ".example";

  const me = { name: "Алексей Морозов", email: at("a.morozov", "northwind") };

  // ---------- провайдеры для мастера добавления ----------
  const providers = [
    { id: "gmail", name: "Gmail / Google Workspace", short: "Gmail", auth: "oauth", color: "#ea4335", glyph: "G",
      imap: { host: "imap.gmail.com", port: 993, sec: "SSL/TLS" }, smtp: { host: "smtp.gmail.com", port: 465, sec: "SSL/TLS" } },
    { id: "outlook", name: "Outlook / Microsoft 365", short: "Outlook", auth: "oauth", color: "#2f78d4", glyph: "O",
      imap: { host: "outlook.office365.com", port: 993, sec: "SSL/TLS" }, smtp: { host: "smtp.office365.com", port: 587, sec: "STARTTLS" } },
    { id: "icloud", name: "iCloud Mail", short: "iCloud", auth: "app-password", color: "#8a93a6", glyph: "iC",
      imap: { host: "imap.mail.me.com", port: 993, sec: "SSL/TLS" }, smtp: { host: "smtp.mail.me.com", port: 587, sec: "STARTTLS" },
      note: "Нужен пароль приложения: appleid.apple.com → Вход и безопасность → Пароли приложений" },
    { id: "yandex", name: "Яндекс Почта", short: "Яндекс", auth: "app-password", color: "#fc3f1d", glyph: "Я",
      imap: { host: "imap.yandex.ru", port: 993, sec: "SSL/TLS" }, smtp: { host: "smtp.yandex.ru", port: 465, sec: "SSL/TLS" },
      note: "Включите IMAP в настройках почты и создайте пароль приложения в Яндекс ID" },
    { id: "fastmail", name: "Fastmail", short: "Fastmail", auth: "app-password", color: "#4c6ef5", glyph: "F",
      imap: { host: "imap.fastmail.com", port: 993, sec: "SSL/TLS" }, smtp: { host: "smtp.fastmail.com", port: 465, sec: "SSL/TLS" } },
    { id: "imap", name: "Другой IMAP / SMTP", short: "IMAP", auth: "password", color: "#4fc1c9", glyph: "@",
      imap: { host: "", port: 993, sec: "SSL/TLS" }, smtp: { host: "", port: 587, sec: "STARTTLS" } },
  ];

  // ---------- репозитории ----------
  const repos = {
    gitstream: { id: "gitstream", name: "gitstream", path: "~/projects/gitstream", branch: "feat/mail-source", ahead: 2, behind: 0, changes: 5, remote: "origin" },
    "tauri-plugin-askpass": { id: "tauri-plugin-askpass", name: "tauri-plugin-askpass", path: "~/projects/tauri-plugin-askpass", branch: "main", ahead: 0, behind: 3, changes: 0, remote: "origin" },
    "northwind-api": { id: "northwind-api", name: "northwind-api", path: "~/work/northwind-api", branch: "release/4.2", ahead: 0, behind: 0, changes: 1, remote: "origin" },
    "northwind-web": { id: "northwind-web", name: "northwind-web", path: "~/work/northwind-web", branch: "main", ahead: 1, behind: 1, changes: 0, remote: "origin" },
    dotfiles: { id: "dotfiles", name: "dotfiles", path: "~/dotfiles", branch: "master", ahead: 0, behind: 0, changes: 2, remote: "origin" },
  };

  // ---------- почтовые учётки ----------
  const accounts = [
    {
      id: "work", name: "Northwind", email: at("a.morozov", "northwind"), provider: "gmail", color: "var(--l1)",
      syncedAt: D(22, 14, 28), status: "ok", quota: { used: 6.4, total: 30 },
      folders: [
        { id: "inbox", name: "Входящие", role: "inbox", icon: "inbox" },
        { id: "starred", name: "Помеченные", role: "starred", icon: "star" },
        { id: "sent", name: "Отправленные", role: "sent", icon: "send" },
        { id: "drafts", name: "Черновики", role: "drafts", icon: "draft" },
        { id: "archive", name: "Архив", role: "archive", icon: "archive" },
        { id: "spam", name: "Спам", role: "spam", icon: "spam" },
        { id: "trash", name: "Корзина", role: "trash", icon: "trash" },
      ],
      labels: [
        { id: "github", name: "GitHub", color: "var(--l3)" },
        { id: "ci", name: "CI", color: "var(--rd)" },
        { id: "release", name: "Релизы", color: "var(--l4)" },
        { id: "team", name: "Команда", color: "var(--l2)" },
      ],
    },
    {
      id: "oss", name: "GitStream OSS", email: at("hello", "gitstream"), provider: "fastmail", color: "var(--l3)",
      syncedAt: D(22, 14, 21), status: "ok", quota: { used: 1.1, total: 50 },
      folders: [
        { id: "inbox", name: "Входящие", role: "inbox", icon: "inbox" },
        { id: "sent", name: "Отправленные", role: "sent", icon: "send" },
        { id: "drafts", name: "Черновики", role: "drafts", icon: "draft" },
        { id: "archive", name: "Архив", role: "archive", icon: "archive" },
        { id: "trash", name: "Корзина", role: "trash", icon: "trash" },
        { id: "lists", name: "Рассылки", role: "custom", icon: "folder" },
      ],
      labels: [
        { id: "sponsors", name: "Спонсоры", color: "var(--l2)" },
        { id: "security", name: "Security", color: "var(--rd)" },
      ],
    },
    {
      id: "personal", name: "Личное", email: at("lesha.morozov", "pochta"), provider: "yandex", color: "var(--l2)",
      syncedAt: D(22, 13, 55), status: "warn", statusText: "Пароль приложения истекает через 5 дней", quota: { used: 8.7, total: 10 },
      folders: [
        { id: "inbox", name: "Входящие", role: "inbox", icon: "inbox" },
        { id: "sent", name: "Отправленные", role: "sent", icon: "send" },
        { id: "drafts", name: "Черновики", role: "drafts", icon: "draft" },
        { id: "archive", name: "Архив", role: "archive", icon: "archive" },
        { id: "spam", name: "Спам", role: "spam", icon: "spam" },
        { id: "trash", name: "Корзина", role: "trash", icon: "trash" },
      ],
      labels: [
        { id: "travel", name: "Поездки", color: "var(--l5)" },
        { id: "bills", name: "Счета", color: "var(--l6)" },
      ],
    },
  ];

  // ---------- дерево (репозитории + учётки вместе, как в панели Repositories) ----------
  const tree = [
    { type: "group", id: "g-oss", name: "Open source", open: true, children: [
      { type: "repo", id: "gitstream" },
      { type: "repo", id: "tauri-plugin-askpass" },
      { type: "mail", id: "oss" },
    ] },
    { type: "group", id: "g-work", name: "Northwind", open: true, children: [
      { type: "repo", id: "northwind-api" },
      { type: "repo", id: "northwind-web" },
      { type: "mail", id: "work" },
    ] },
    { type: "repo", id: "dotfiles" },
    { type: "mail", id: "personal" },
  ];

  // ---------- люди ----------
  const P = {
    gh: { name: "GitHub", email: at("notifications", "github"), bot: true, initials: "GH", color: "#57606a" },
    ghci: { name: "GitHub Actions", email: at("ci", "github"), bot: true, initials: "GA", color: "#2f6fdb" },
    marina: { name: "Марина Ковалёва", email: at("m.kovaleva", "northwind") },
    ilya: { name: "Илья Соколов", email: at("i.sokolov", "northwind") },
    olga: { name: "Ольга Белова", email: at("o.belova", "northwind") },
    pm: { name: "Дмитрий Зайцев", email: at("d.zaytsev", "northwind") },
    hr: { name: "Northwind HR", email: at("hr", "northwind"), bot: true, initials: "HR", color: "#8a93a6" },
    sentry: { name: "Sentry", email: at("alerts", "sentry"), bot: true, initials: "S", color: "#6c5fc7" },
    linear: { name: "Linear", email: at("notify", "linear"), bot: true, initials: "L", color: "#5e6ad2" },
    kenji: { name: "Kenji Watanabe", email: at("kenji", "watanabe-dev") },
    sarah: { name: "Sarah Lindqvist", email: at("sarah", "lindqvist") },
    gsponsor: { name: "GitHub Sponsors", email: at("sponsors", "github"), bot: true, initials: "♥", color: "#db61a2" },
    tauri: { name: "Tauri Weekly", email: at("weekly", "tauri-news"), bot: true, initials: "T", color: "#24c8db" },
    sec: { name: "Paolo Ricci", email: at("p.ricci", "securelab") },
    mom: { name: "Мама", email: at("mama", "pochta"), initials: "М", color: "#f0955a" },
    rzd: { name: "РЖД", email: at("tickets", "rail"), bot: true, initials: "Р", color: "#e21a1a" },
    bank: { name: "Банк «Северный»", email: at("info", "bank-severny"), bot: true, initials: "БС", color: "#1e8a5a" },
    friend: { name: "Сергей Пахомов", email: at("s.pahomov", "pochta") },
    ozon: { name: "Маркетплейс", email: at("orders", "market"), bot: true, initials: "М", color: "#2f6fdb" },
  };
  const ME = (acc) => ({ name: me.name, email: accounts.find((a) => a.id === acc).email });

  // ---------- письма ----------
  // git: связь с репозиторием (для кросс-ссылок «открыть в графе»)
  const messages = [
    // ===== work / inbox =====
    { id: "w1", parents: ["w1a"], account: "work", folder: "inbox", thread: "t-pr412", from: P.gh, to: [ME("work")], date: D(22, 14, 12), unread: true, starred: false, labels: ["github"],
      subject: "Re: [northwind/northwind-api] Rate limiter for /v2/orders (PR #412)",
      snippet: "@marina-k approved these changes. LGTM, один комментарий про тайм-аут в redis — можно в отдельном PR.",
      git: { repo: "northwind-api", pr: 412, branch: "feat/rate-limit", sha: "9f3c2e1" },
      body: `<p><b>marina-k</b> approved these changes.</p><div class="gh-card"><p><b>src/middleware/rate_limit.rs</b> line 48</p><pre>- let ttl = Duration::from_secs(60);
+ let ttl = Duration::from_secs(cfg.window_secs);</pre><p>LGTM. Один комментарий про тайм-аут в redis — можно в отдельном PR.</p></div><p>Reply to this email directly or <a href="#">view it on GitHub</a>.</p>` },
    { id: "w1a", account: "work", folder: "inbox", thread: "t-pr412", from: P.gh, to: [ME("work")], date: D(22, 11, 40), unread: false, labels: ["github"],
      subject: "[northwind/northwind-api] Rate limiter for /v2/orders (PR #412)",
      snippet: "alex-morozov opened #412: token bucket на redis, конфиг window_secs, метрики",
      git: { repo: "northwind-api", pr: 412, branch: "feat/rate-limit", sha: "9f3c2e1" },
      body: `<p><b>alex-morozov</b> opened pull request <a href="#">#412</a>.</p><div class="gh-card"><p><b>Rate limiter for /v2/orders</b></p><ul><li>token bucket на redis</li><li>конфиг <code>rate_limit.window_secs</code></li><li>метрики в prometheus</li></ul><p class="muted">3 commits · 7 files changed · +214 −38</p></div>` },
    { id: "w2", account: "work", folder: "inbox", thread: "t-ci", from: P.ghci, to: [ME("work")], date: D(22, 13, 47), unread: true, labels: ["ci"],
      subject: "[northwind/northwind-web] Run failed: CI — main (a41be07)",
      snippet: "Run failed for main (a41be07). e2e / checkout-flow — failed in 4m 12s",
      git: { repo: "northwind-web", branch: "main", sha: "a41be07" },
      body: `<div class="gh-card"><p><b style="color:var(--rd)">✕ Run failed</b> · CI · <code>main</code> · <code>a41be07</code></p><ul><li>✓ lint — 38s</li><li>✓ unit — 1m 52s</li><li style="color:var(--rd)">✕ e2e / checkout-flow — 4m 12s</li></ul><pre>Error: Timed out 30000ms waiting for expect(locator).toBeVisible()
  at tests/checkout.spec.ts:57:41</pre></div><p><a href="#">View workflow run</a></p>` },
    { id: "w3", account: "work", folder: "inbox", thread: "t-release", from: P.pm, to: [ME("work"), P.marina, P.ilya], cc: [P.olga], date: D(22, 12, 5), unread: true, starred: true, labels: ["release", "team"],
      subject: "Релиз 4.2 — план на четверг",
      snippet: "Коллеги, фиксируем: code freeze в среду 18:00, релиз в четверг утром. Алексей — на тебе миграции и rate limiter…",
      attachments: [{ name: "release-4.2-checklist.pdf", size: "212 КБ", type: "pdf" }, { name: "rollout.xlsx", size: "48 КБ", type: "xls" }],
      git: { repo: "northwind-api", branch: "release/4.2" },
      body: `<p>Коллеги, привет!</p><p>Фиксируем план по 4.2:</p><ul><li><b>Среда, 18:00</b> — code freeze, ветка <code>release/4.2</code></li><li><b>Четверг, 10:00</b> — выкатка на прод, канарейка 10%</li><li><b>Четверг, 14:00</b> — 100%, если метрики ок</li></ul><p>Алексей — на тебе миграции и rate limiter (#412). Марина — e2e на checkout, там сейчас красное. Илья — дежурство.</p><p>Чек-лист и раскатка во вложении.</p><p>Дмитрий</p>` },
    { id: "w3b", parents: ["w3"], account: "work", folder: "inbox", thread: "t-release", from: P.marina, to: [P.pm, ME("work"), P.ilya], date: D(22, 12, 31), unread: false, labels: ["release", "team"],
      subject: "Re: Релиз 4.2 — план на четверг",
      snippet: "e2e упал из-за селектора после редизайна корзины, чиню, PR будет к вечеру.",
      body: `<p>e2e упал из-за селектора после редизайна корзины, чиню — PR будет к вечеру.</p><blockquote>Марина — e2e на checkout, там сейчас красное.</blockquote><p>М.</p>` },
    { id: "w3c", parents: ["w3"], account: "work", folder: "inbox", thread: "t-release", from: P.ilya, to: [P.pm, ME("work"), P.marina], date: D(22, 13, 2), unread: true, labels: ["release", "team"],
      subject: "Re: Релиз 4.2 — план на четверг",
      snippet: "Ок по дежурству. Алексей, миграция 0042 на проде займёт ~6 минут на orders — нужен lock timeout?",
      body: `<p>Ок по дежурству.</p><blockquote>Алексей — на тебе миграции и rate limiter (#412).</blockquote><p>Алексей, миграция <code>0042_orders_idx</code> на проде займёт ~6 минут на <code>orders</code> — давай сделаем <code>CREATE INDEX CONCURRENTLY</code>, чтобы не держать lock?</p><p>Илья</p>` },
    { id: "w4", account: "work", folder: "inbox", thread: "t-sentry", from: P.sentry, to: [ME("work")], date: D(22, 9, 18), unread: false, labels: [],
      subject: "[northwind-api] New issue: PanicException in orders::list",
      snippet: "called `Option::unwrap()` on a `None` value — 128 events, 41 users in the last hour",
      git: { repo: "northwind-api", sha: "c7d01aa" },
      body: `<div class="gh-card"><p><b>PanicException</b> · orders::list</p><pre>called \`Option::unwrap()\` on a \`None\` value
  at src/orders/list.rs:112</pre><p class="muted">128 events · 41 users · first seen 08:57 · release 4.1.3</p></div><p><a href="#">Open in Sentry</a></p>` },
    { id: "w5", account: "work", folder: "inbox", thread: "t-linear", from: P.linear, to: [ME("work")], date: D(21, 18, 40), unread: false, labels: [],
      subject: "NW-1288 assigned to you: Экспорт заказов в CSV падает на 50k+ строк",
      snippet: "Дмитрий Зайцев assigned NW-1288 to you. Priority: High. Cycle 51",
      body: `<p><b>Дмитрий Зайцев</b> assigned <b>NW-1288</b> to you.</p><div class="gh-card"><p><b>Экспорт заказов в CSV падает на 50k+ строк</b></p><p class="muted">Priority: High · Cycle 51 · Label: backend</p><p>Похоже на OOM в воркере — собираем всё в память перед записью.</p></div>` },
    { id: "w6", account: "work", folder: "inbox", thread: "t-olga", from: P.olga, to: [ME("work")], date: D(21, 15, 3), unread: false, starred: true, labels: ["team"],
      subject: "Схема для нового биллинга",
      snippet: "Привет! Скинула черновик схемы, глянь, пожалуйста, до пятницы — особенно часть с идемпотентностью.",
      attachments: [{ name: "billing-v2.png", size: "1,4 МБ", type: "img" }],
      body: `<p>Привет!</p><p>Скинула черновик схемы, глянь, пожалуйста, до пятницы — особенно часть с идемпотентностью платежей.</p><p>Спасибо!<br>Оля</p>` },
    { id: "w7", account: "work", folder: "inbox", thread: "t-hr", from: P.hr, to: [ME("work")], date: D(19, 10, 0), unread: false, labels: [],
      subject: "Новогодний корпоратив 27 декабря 🎄",
      snippet: "Ждём всех 27 декабря в 19:00. Подтвердите участие до 23.12 по ссылке.",
      body: `<p>Друзья!</p><p>Ждём всех <b>27 декабря в 19:00</b>. Подтвердите участие до 23.12 по <a href="#">ссылке</a>.</p><p>HR</p>` },
    { id: "w8", account: "work", folder: "inbox", thread: "t-dep", from: P.gh, to: [ME("work")], date: D(17, 6, 12), unread: false, labels: ["github"],
      subject: "[northwind/northwind-web] Bump vite from 6.2.1 to 6.3.0 (PR #977)",
      snippet: "dependabot[bot] opened #977: Bumps vite from 6.2.1 to 6.3.0",
      git: { repo: "northwind-web", pr: 977, branch: "dependabot/npm/vite-6.3.0" },
      body: `<p><b>dependabot[bot]</b> opened <a href="#">#977</a>.</p><div class="gh-card"><p>Bumps <b>vite</b> from 6.2.1 to 6.3.0.</p></div>` },
    // work / sent / drafts
    { id: "w9", parents: ["w3c"], account: "work", folder: "sent", thread: "t-release", from: ME("work"), to: [P.pm, P.marina, P.ilya], date: D(22, 13, 20), unread: false, labels: ["release"],
      subject: "Re: Релиз 4.2 — план на четверг",
      snippet: "Да, сделаю CONCURRENTLY, обновлю миграцию сегодня. Rate limiter почти готов — жду ревью.",
      body: `<p>Да, сделаю <code>CONCURRENTLY</code>, обновлю миграцию сегодня. Rate limiter почти готов — жду ревью.</p><p>Алексей</p>` },
    { id: "w10", parents: ["w6"], account: "work", folder: "drafts", thread: "t-olga", from: ME("work"), to: [P.olga], date: D(22, 10, 2), unread: false, draft: true, labels: [],
      subject: "Re: Схема для нового биллинга",
      snippet: "Оля, посмотрел. По идемпотентности: ключ лучше хранить на стороне…",
      body: `<p>Оля, посмотрел. По идемпотентности: ключ лучше хранить на стороне…</p>` },
    { id: "w11", account: "work", folder: "archive", thread: "t-old1", from: P.pm, to: [ME("work")], date: N(28, 16, 10), unread: false, labels: ["team"],
      subject: "Итоги ретро цикла 50",
      snippet: "Спасибо всем! Главное: меньше WIP, ревью в течение дня, флаки-тесты — в отдельный борд.",
      body: `<p>Спасибо всем!</p><ul><li>меньше WIP</li><li>ревью в течение дня</li><li>флаки-тесты — в отдельный борд</li></ul>` },

    { id: "w3d", parents: ["w3b", "w9"], account: "work", folder: "inbox", thread: "t-release", from: P.pm, to: [ME("work"), P.marina, P.ilya], date: D(22, 13, 41), unread: true, labels: ["release"],
      subject: "Re: Релиз 4.2 — план на четверг",
      snippet: "Отлично, тогда план без изменений: миграция CONCURRENTLY, фикс e2e сегодня вечером.",
      git: { repo: "northwind-api", branch: "release/4.2" },
      body: `<p>Отлично, тогда план без изменений:</p><ul><li>миграция через <code>CONCURRENTLY</code></li><li>фикс e2e сегодня вечером</li></ul><blockquote>Да, сделаю CONCURRENTLY, обновлю миграцию сегодня.</blockquote><p>Дмитрий</p>` },
    { id: "w12", account: "work", folder: "inbox", thread: "t-review", from: P.ilya, to: [ME("work")], date: D(18, 16, 20), unread: false, labels: ["team"],
      subject: "Пул соединений под нагрузкой",
      snippet: "Прогнал нагрузку: на 400 rps упираемся в пул из 20 соединений. Предлагаю 50 и таймаут 3 с.",
      git: { repo: "northwind-api", sha: "51be7f0" },
      body: `<p>Прогнал нагрузку: на 400 rps упираемся в пул из 20 соединений.</p><p>Предлагаю 50 и таймаут 3 с. Посмотришь?</p><p>Илья</p>` },
    { id: "w12a", parents: ["w12"], account: "work", folder: "sent", thread: "t-review", from: ME("work"), to: [P.ilya], date: D(18, 17, 5), unread: false, labels: [],
      subject: "Re: Пул соединений под нагрузкой",
      snippet: "Согласен на 50. Таймаут давай 5 с, иначе отчёты начнут падать.",
      body: `<p>Согласен на 50. Таймаут давай 5 с, иначе отчёты начнут падать.</p><p>Алексей</p>` },
    { id: "w12b", parents: ["w12a"], account: "work", folder: "inbox", thread: "t-review", from: P.ilya, to: [ME("work")], date: D(19, 9, 48), unread: false, labels: ["team"],
      subject: "Re: Пул соединений под нагрузкой",
      snippet: "Поставил 5 с, закоммитил. p99 упал с 840 до 210 мс.",
      git: { repo: "northwind-api", sha: "51be7f0" },
      body: `<p>Поставил 5 с, закоммитил. p99 упал с 840 до 210 мс.</p><blockquote>Таймаут давай 5 с, иначе отчёты начнут падать.</blockquote>` },
    { id: "w13", account: "work", folder: "inbox", thread: "t-vac", from: P.hr, to: [ME("work")], date: D(16, 12, 0), unread: false, labels: [],
      subject: "График отпусков на первый квартал",
      snippet: "Заполните таблицу до 26 декабря. Пока отпуск указали 9 человек из 24.",
      attachments: [{ name: "otpuska-q1.xlsx", size: "31 КБ", type: "xls" }],
      body: `<p>Заполните таблицу до 26 декабря. Пока отпуск указали 9 человек из 24.</p>` },
    { id: "w14", account: "work", folder: "inbox", thread: "t-marina", from: P.marina, to: [ME("work")], date: D(15, 14, 32), unread: false, labels: ["team"],
      subject: "Корзина: новый текст ошибки оплаты",
      snippet: "Сейчас пишем «Ошибка 402». Предлагаю: «Банк отклонил платёж. Попробуйте другую карту».",
      git: { repo: "northwind-web", sha: "e05c9b7" },
      body: `<p>Сейчас пишем «Ошибка 402». Предлагаю:</p><p><b>Банк отклонил платёж. Попробуйте другую карту.</b></p><p>Код ответа API менять не нужно.</p><p>Марина</p>` },

    // ===== oss / inbox =====
    { id: "o1", account: "oss", folder: "inbox", thread: "t-issue", from: P.gh, to: [ME("oss")], date: D(22, 14, 2), unread: true, labels: [],
      subject: "[gitstream/gitstream] Pull hangs on repos with LFS (Issue #318)",
      snippet: "kenjiw: On 2.1.3, pull never finishes on a repo with git-lfs. Git output shows smudge filter waiting…",
      git: { repo: "gitstream", issue: 318, branch: "fix/lfs-pull" },
      body: `<p><b>kenjiw</b> opened issue <a href="#">#318</a>.</p><div class="gh-card"><p><b>Pull hangs on repos with LFS</b></p><p>On 2.1.3, pull never finishes on a repo with git-lfs. Git output shows smudge filter waiting for credentials. Works from terminal.</p><pre>git version 2.47.1
git-lfs/3.6.0 (GitHub; linux amd64; go 1.23.3)</pre></div>` },
    { id: "o2", account: "oss", folder: "inbox", thread: "t-kenji", from: P.kenji, to: [ME("oss")], date: D(22, 9, 41), unread: true, starred: true, labels: [],
      subject: "Contributing: Japanese locale for GitStream",
      snippet: "Hi Alex! I'd love to contribute a ja-JP locale. Is useI18n ready for a third language, or should I wait…",
      attachments: [{ name: "0001-i18n-add-ja-JP-dictionary.patch", size: "14 КБ", type: "patch" }],
      git: { repo: "gitstream", branch: "feat/i18n-ja" },
      body: `<p>Hi Alex!</p><p>I'd love to contribute a <b>ja-JP</b> locale. Is <code>useI18n</code> ready for a third language, or should I wait for the dictionary refactor you mentioned in #290?</p><p>I already have ~70% of strings translated, the first patch is attached. Fork: <a href="#">kenjiw/gitstream, feat/i18n-ja</a>.</p><p>Best,<br>Kenji</p>` },
    { id: "o3", account: "oss", folder: "inbox", thread: "t-sec", from: P.sec, to: [ME("oss")], date: D(21, 22, 15), unread: true, labels: ["security"],
      subject: "[Security] askpass bridge accepts connections without nonce check on Windows",
      snippet: "Hello, I believe I found an issue in the askpass TCP bridge. Details in the encrypted attachment.",
      attachments: [{ name: "report.txt.asc", size: "6 КБ", type: "txt" }],
      git: { repo: "gitstream", path: "src-tauri/src/askpass.rs" },
      body: `<p>Hello,</p><p>I believe I found an issue in the askpass TCP bridge (<code>askpass.rs</code>). Details in the encrypted attachment — your key from SECURITY.md.</p><p>90-day disclosure window, happy to coordinate.</p><p>Paolo Ricci · SecureLab</p>` },
    { id: "o4", account: "oss", folder: "inbox", thread: "t-spons", from: P.gsponsor, to: [ME("oss")], date: D(20, 8, 0), unread: false, labels: ["sponsors"],
      subject: "You have a new sponsor! 🎉",
      snippet: "sarah-l is now sponsoring you for $10/month.",
      body: `<p><b>sarah-l</b> is now sponsoring you for <b>$10/month</b>.</p><p>“Thanks for GitStream, the Sync Assistant saved my Friday.”</p>` },
    { id: "o5", account: "oss", folder: "inbox", thread: "t-rel", from: P.gh, to: [ME("oss")], date: D(19, 17, 30), unread: false, labels: [],
      subject: "[gitstream/gitstream] Release v2.1.3",
      snippet: "v2.1.3 published. fix: keep Worktrees rows to a single line",
      git: { repo: "gitstream", tag: "v2.1.3", sha: "7a8a695" },
      body: `<p>Release <b>v2.1.3</b> published.</p><div class="gh-card"><ul><li>fix: keep Worktrees rows to a single line</li><li>feat: compare and pin a selection of commits in Overlap</li></ul><p class="muted">GitStream_2.1.3_amd64.AppImage · .deb · .rpm</p></div>` },
    { id: "o6", account: "oss", folder: "lists", thread: "t-tauri", from: P.tauri, to: [ME("oss")], date: D(18, 12, 0), unread: true, labels: [],
      subject: "Tauri Weekly #212 — Tauri 2.4, mobile plugins, IPC benchmarks",
      snippet: "This week: Tauri 2.4 lands with faster IPC, new mobile plugin template, and community showcase…",
      body: `<p><b>This week</b></p><ul><li>Tauri 2.4 lands with faster IPC</li><li>New mobile plugin template</li><li>Community showcase: GitStream skins</li></ul>` },
    { id: "o7", account: "oss", folder: "inbox", thread: "t-sarah", from: P.sarah, to: [ME("oss")], date: N(30, 11, 20), unread: false, labels: [],
      subject: "Feature idea: show email patches as commits?",
      snippet: "Wild idea: some projects still take patches over email (git send-email). Could GitStream apply them…",
      body: `<p>Wild idea: some projects still take patches over email (<code>git send-email</code>). Could GitStream show them as commits and apply with <code>git am</code>?</p><p>— Sarah</p>` },
    { id: "o8", parents: ["o2"], account: "oss", folder: "sent", thread: "t-kenji", from: ME("oss"), to: [P.kenji], date: D(22, 10, 15), unread: false, labels: [],
      subject: "Re: Contributing: Japanese locale for GitStream",
      snippet: "Kenji, thank you! Dictionary refactor landed in 2.1.0 — you can open a PR against main.",
      body: `<p>Kenji, thank you! The dictionary refactor landed in 2.1.0 — you can open a PR against <code>main</code>. I'll review this week.</p><p>Alex</p>` },

    // ===== personal / inbox =====
    { id: "p1", account: "personal", folder: "inbox", thread: "t-mom", from: P.mom, to: [ME("personal")], date: D(22, 11, 3), unread: true, labels: [],
      subject: "Новый год",
      snippet: "Лёша, вы приедете 31-го? Папа спрашивает, брать ли ёлку побольше 🙂",
      body: `<p>Лёша, вы приедете 31-го? Папа спрашивает, брать ли ёлку побольше 🙂</p><p>Целую</p>` },
    { id: "p2", account: "personal", folder: "inbox", thread: "t-rzd", from: P.rzd, to: [ME("personal")], date: D(21, 20, 44), unread: false, starred: true, labels: ["travel"],
      subject: "Электронный билет: Москва → Санкт-Петербург, 30 декабря",
      snippet: "Поезд 752А «Сапсан», отправление 30.12 в 07:00, вагон 5, место 23.",
      attachments: [{ name: "ticket-752A.pdf", size: "96 КБ", type: "pdf" }],
      body: `<div class="gh-card"><p><b>Поезд 752А «Сапсан»</b></p><p>Москва (Ленинградский) → Санкт-Петербург (Московский)</p><p>30.12 · 07:00 → 10:45 · вагон 5 · место 23</p></div><p>Билет во вложении.</p>` },
    { id: "p3", account: "personal", folder: "inbox", thread: "t-bank", from: P.bank, to: [ME("personal")], date: D(20, 9, 30), unread: false, labels: ["bills"],
      subject: "Выписка по карте за ноябрь",
      snippet: "Выписка по карте *4417 за ноябрь 2026 во вложении.",
      attachments: [{ name: "statement-2026-11.pdf", size: "180 КБ", type: "pdf" }],
      body: `<p>Выписка по карте *4417 за ноябрь 2026 во вложении.</p>` },
    { id: "p4", account: "personal", folder: "inbox", thread: "t-friend", from: P.friend, to: [ME("personal")], date: D(19, 21, 12), unread: false, labels: [],
      subject: "Баня в субботу?",
      snippet: "Собираемся в субботу к 16:00, как обычно. Ты с нами?",
      body: `<p>Собираемся в субботу к 16:00, как обычно. Ты с нами?</p><p>С.</p>` },
    { id: "p4b", parents: ["p4"], account: "personal", folder: "inbox", thread: "t-friend", from: ME("personal"), to: [P.friend], date: D(19, 22, 1), unread: false, labels: [],
      subject: "Re: Баня в субботу?",
      snippet: "Да, буду! Возьму веники.",
      body: `<p>Да, буду! Возьму веники.</p>` },
    { id: "p5", account: "personal", folder: "inbox", thread: "t-shop", from: P.ozon, to: [ME("personal")], date: D(18, 10, 0), unread: true, labels: [],
      subject: "Заказ №58-221 доставлен в пункт выдачи",
      snippet: "Заберите заказ до 25 декабря. Код получения: 4821.",
      body: `<p>Заберите заказ до 25 декабря. Код получения: <b>4821</b>.</p>` },
    { id: "p6", account: "personal", folder: "spam", thread: "t-spam", from: { name: "Prize Center", email: at("win", "prize"), bot: true }, to: [ME("personal")], date: D(21, 4, 4), unread: true, labels: [],
      subject: "Вы выиграли iPhone 18!!!", snippet: "Только сегодня — подтвердите получение приза…", body: `<p>Только сегодня…</p>` },
  ];
  messages.sort((a, b) => (a.date < b.date ? 1 : -1));

  // ---------- коммиты по репозиториям (parents задают граф) ----------
  const A = "Алексей Морозов", I = "Илья Соколов", K = "Марина Ковалёва", Z = "Дмитрий Зайцев";
  const C = (sha, parents, msg, author, date, refs, unpushed) => ({ sha, parents, msg, author, date, refs: refs || [], unpushed: !!unpushed });
  const head = (n) => ({ t: "head", n }), loc = (n) => ({ t: "loc", n }), rem = (n) => ({ t: "rem", n }), tg = (n) => ({ t: "tag", n });
  const commitsBy = {
    gitstream: [
      C("e41f0c2", ["b93a17d"], "wip: mail source, account tree node", A, D(22, 13, 58), [head("feat/mail-source")], true),
      C("b93a17d", ["7a8a695"], "feat(mail): IMAP probe command", A, D(22, 11, 4), [], true),
      C("58d2ac9", ["7a8a695"], "fix(pull): do not wait for lfs smudge prompt", A, D(21, 19, 15), [loc("fix/lfs-pull")], true),
      C("7a8a695", ["d2d6e62"], "chore: bump version to 2.1.3", A, D(19, 17, 22), [loc("main"), rem("origin/main"), tg("v2.1.3")]),
      C("d2d6e62", ["4254fb3"], "fix: keep Worktrees rows to a single line", A, D(19, 16, 40)),
      C("c19e4b8", ["a77d310"], "i18n: scaffold ja-JP dictionary", "Kenji Watanabe", D(18, 8, 5), [rem("kenjiw/feat/i18n-ja")]),
      C("4254fb3", ["1802006"], "chore: bump version to 2.1.2", A, D(17, 12, 10), [tg("v2.1.2")]),
      C("1802006", ["f0a9b21"], "feat: compare and pin a selection of commits in Overlap", A, D(17, 11, 5)),
      C("f0a9b21", ["4e1b603", "3c6e8d4"], "Merge pull request #301 from kenjiw/fix-blame-utf8", A, D(15, 19, 0)),
      C("3c6e8d4", ["a77d310"], "fix(blame): decode non-UTF8 author names", "Kenji Watanabe", D(15, 9, 12), [rem("kenjiw/fix-blame-utf8")]),
      C("4e1b603", ["a77d310"], "feat: compare stashes with HEAD or the selected commit", A, D(14, 18, 30)),
      C("a77d310", ["6be2f9a"], "refactor(i18n): split dictionaries per feature", A, D(12, 15, 2), [tg("v2.1.0")]),
      C("6be2f9a", ["0cd1e57"], "feat(skins): Graphite light variant", A, D(10, 13, 45)),
      C("0cd1e57", ["91b7e3d"], "fix(sync): force-with-lease when tree is identical", A, D(8, 11, 20)),
      C("91b7e3d", ["2fd08c6"], "feat(graph): highlight branch under cursor", A, D(5, 10, 2)),
      C("2fd08c6", [], "docs: README screenshots", A, D(3, 18, 44)),
    ],
    "northwind-api": [
      C("9f3c2e1", ["d18b40e"], "feat(orders): rate limiter for /v2/orders", A, D(22, 11, 32), [loc("feat/rate-limit"), rem("origin/feat/rate-limit")]),
      C("d18b40e", ["c7d01aa"], "feat(redis): token bucket script", A, D(21, 18, 10)),
      C("a90f5d2", ["c7d01aa"], "chore(release): start 4.2", Z, D(21, 12, 0), [head("release/4.2"), rem("origin/release/4.2")]),
      C("c7d01aa", ["51be7f0"], "refactor(orders): extract list query", K, D(20, 15, 21), [loc("main"), rem("origin/main")]),
      C("51be7f0", ["6e2a9c4"], "perf(db): pool size 50, timeout 5s", I, D(19, 9, 40)),
      C("6e2a9c4", ["0b7714f", "77cd1e8"], "Merge branch 'feat/csv-export'", Z, D(17, 17, 3)),
      C("77cd1e8", ["3a5f0d9"], "feat(export): orders to CSV", A, D(17, 13, 26)),
      C("0b7714f", ["3a5f0d9"], "fix(auth): refresh token race", I, D(16, 11, 48)),
      C("3a5f0d9", ["e8d6b12"], "chore: release 4.1.3", Z, D(12, 10, 0), [tg("4.1.3")]),
      C("e8d6b12", [], "test(orders): idempotency cases", K, D(11, 16, 37)),
    ],
    "northwind-web": [
      C("b62e8f3", ["a41be07"], "fix(cart): empty state spacing", A, D(22, 14, 5), [head("main")], true),
      C("a41be07", ["e05c9b7"], "feat(cart): redesign checkout", K, D(22, 13, 35), [rem("origin/main")]),
      C("5cc01d8", ["e05c9b7"], "Bump vite from 6.2.1 to 6.3.0", "dependabot[bot]", D(17, 6, 10), [rem("origin/dependabot/npm/vite-6.3.0")]),
      C("e05c9b7", ["1d9a3f6"], "refactor(errors): payment error codes", K, D(15, 14, 5)),
      C("1d9a3f6", [], "feat(cart): saved addresses", A, D(13, 12, 50)),
    ],
    "tauri-plugin-askpass": [
      C("f27a610", ["8be0c13"], "fix: close socket after nonce mismatch", A, D(9, 20, 14), [rem("origin/main")]),
      C("8be0c13", ["40d7e2a"], "docs: usage with ssh-agent", A, D(6, 12, 31), [head("main"), tg("v0.3.0")]),
      C("40d7e2a", [], "feat: SSH_ASKPASS_REQUIRE support", A, D(2, 9, 5)),
    ],
    dotfiles: [
      C("c03d9a1", ["72e1f4b"], "zsh: faster prompt", A, D(14, 23, 10), [head("master"), rem("origin/master")]),
      C("72e1f4b", [], "git: rebase.autostash", A, D(1, 22, 40)),
    ],
  };
  const files = [
    { st: "M", path: "src/components/RepositoriesPanel.vue" },
    { st: "A", path: "src/composables/useMail.ts" },
    { st: "A", path: "src-tauri/src/mail/imap.rs" },
    { st: "M", path: "src-tauri/src/commands.rs" },
    { st: "U", path: "docs/design/mail/index.html" },
  ];

  // ---------- хелперы над данными ----------
  const acc = (id) => accounts.find((a) => a.id === id);
  const folderMessages = (accountId, folderId) => messages.filter((m) =>
    (accountId === "*" || m.account === accountId) &&
    (folderId === "starred" ? m.starred : m.folder === folderId));
  const unreadCount = (accountId, folderId = "inbox") => folderMessages(accountId, folderId).filter((m) => m.unread).length;
  const thread = (threadId) => messages.filter((m) => m.thread === threadId).sort((a, b) => (a.date > b.date ? 1 : -1));
  /** Сгруппировать список писем по тредам: [{thread, last, count, unread, participants, messages}] */
  function threads(list) {
    const map = new Map();
    for (const m of list) {
      if (!map.has(m.thread)) map.set(m.thread, []);
      map.get(m.thread).push(m);
    }
    return [...map.entries()].map(([t, ms]) => {
      ms.sort((a, b) => (a.date > b.date ? 1 : -1));
      const all = thread(t).filter((m) => m.account === ms[0].account);
      return { thread: t, last: ms[ms.length - 1], first: all[0], count: all.length, unread: ms.some((m) => m.unread),
        starred: ms.some((m) => m.starred), participants: [...new Map(all.map((m) => [m.from.email, m.from])).values()], messages: all };
    }).sort((a, b) => (a.last.date < b.last.date ? 1 : -1));
  }

  window.GS_MOCK = { me, providers, repos, accounts, tree, people: P, messages, commitsBy, files, at,
    acc, folderMessages, unreadCount, thread, threads };
})();
