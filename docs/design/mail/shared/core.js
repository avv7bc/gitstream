/* GitStream Mail — ядро прототипов: состояние, действия, общие куски интерфейса.
   Вариант задаёт раскладку: GSCore.start({ id, layout(S) -> html, regions: {имя: () => html}, ... }).
   В раскладке:  data-r="имя"    — регион, перерисовывается функцией regions[имя]
                 data-slot="..." — место для живого узла (редактор письма), переживает перерисовку
                 data-act / data-arg — действие по клику, data-ctx — контекстное меню, data-in — ввод
   Параметры варианта:
     wizard   "dialog" | "sheet" | "side" | "console" | "steps"
     inline   true — ответ открывается рядом с письмом, false — там же, где новое письмо
     treeKind () => "all" | "repo" | "mail" */
(function () {
  "use strict";
  const { icon, esc, h, $, $$, avatar, fmtDate, fmtTime, fmtFull, dateGroup, menu, toast, dialog } = GS;
  const M = GS_MOCK;
  let V = null, app = null;

  const S = {
    mode: "mail", repo: "gitstream", acc: "work", folder: "inbox", label: null,
    thread: null, msg: null, q: "", f: { unread: false, starred: false, att: false, git: false },
    expanded: new Set(), collapsed: new Set(), openAcc: new Set(), quote: new Set(),
    commit: null, hlBranch: null, back: null, file: 0, bq: "",
    sync: {}, inline: null, main: null, wiz: null, log: [], density: "cozy", bottomTab: "mail", view: "text",
    accs: null, labels: new Set(), smart: new Set(),
  };

  // ============================================================ отрисовка
  const R = {};
  function paint(host, html) {
    if (host.__html === html) return;
    const a = document.activeElement;
    const key = a && host.contains(a) ? a.dataset.k : null;
    const sel = key && a.selectionStart != null ? [a.selectionStart, a.selectionEnd] : null;
    const scr = $$("[data-scroll]", host).map((e) => [e.dataset.scroll, e.scrollTop]);
    host.innerHTML = html; host.__html = html;
    for (const [k, t] of scr) { const e = $$("[data-scroll]", host).find((x) => x.dataset.scroll === k); if (e) e.scrollTop = t; }
    if (key) { const e = $(`[data-k="${key}"]`, host); if (e) { e.focus(); if (sel) try { e.setSelectionRange(...sel); } catch (_) { /* type=email */ } } }
  }
  function render() {
    if (!V) return;
    if (V.before) V.before(S);
    const sk = V.layout(S);
    if (app.__sk !== sk) { app.innerHTML = sk; app.__sk = sk; }
    for (const el of $$("[data-r]", app)) paint(el, (V.regions?.[el.dataset.r] || R[el.dataset.r])());
    for (const el of $$("[data-slot]", app)) {
      const c = S[el.dataset.slot];
      if (c && c.el.parentNode !== el) el.replaceChildren(c.el);
    }
    paintWizard();
    if (S.follow) { S.follow = false; for (const e of $$("[data-cur]", app)) e.scrollIntoView({ block: "nearest" }); }
  }

  // ============================================================ данные
  const ALL = { id: "*", name: "Все входящие", email: "", color: "var(--mu)", labels: [], folders: [] };
  const cur = () => (S.acc === "*" ? (S.accs?.size === 1 && M.acc([...S.accs][0])) || ALL : M.acc(S.acc) || ALL);
  const msg = (id) => M.messages.find((m) => m.id === id);
  const prov = (a) => M.providers.find((p) => p.id === a.provider) || M.providers[5];
  const isMine = (m) => M.accounts.some((a) => a.email === m.from.email);
  const labelOf = (m, id) => (M.acc(m.account)?.labels || []).find((l) => l.id === id);
  const folderName = (a, id) => (a.folders || []).find((f) => f.id === id)?.name || ROLE[id]?.[0] || id;
  const ROLE = { inbox: ["Входящие", "inbox"], starred: ["Помеченные", "star"], sent: ["Отправленные", "send"], drafts: ["Черновики", "draft"], archive: ["Архив", "archive"], spam: ["Спам", "spam"], trash: ["Корзина", "trash"] };
  const sortMsgs = () => M.messages.sort((a, b) => (a.date < b.date ? 1 : -1));
  let seq = 0;
  const nowIso = () => new Date(GS.NOW.getTime() + ++seq * 1000).toISOString();
  const plural = (n, a, b, c) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? a : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? b : c}`;

  const SMART = {
    unread: ["Непрочитанные", "mail", (t) => t.unread],
    att: ["С вложениями", "clip", (t) => t.messages.some((m) => m.attachments?.length)],
    git: ["Связаны с git", "branch", (t) => t.messages.some((m) => m.git)],
    answer: ["Ждут ответа", "reply", (t) => { const l = t.messages[t.messages.length - 1]; return !l.from.bot && !isMine(l); }],
    people: ["От людей", "user", (t) => !t.last.from.bot],
    bots: ["Уведомления", "bell", (t) => !!t.last.from.bot],
  };

  function inScope(m) {
    if (S.acc !== "*" ? m.account !== S.acc : S.accs && !S.accs.has(m.account)) return false;
    if (S.label) return m.folder !== "trash" && m.folder !== "spam" && (m.labels || []).includes(S.label);
    if (S.labels.size && !(m.labels || []).some((l) => S.labels.has(l))) return false;
    if (S.folder === "starred") return m.starred && m.folder !== "trash";
    return m.folder === S.folder;
  }
  /** Поиск: слова + from: is:unread is:starred has:attachment repo: */
  function matchQuery(m, q) {
    return q.trim().toLowerCase().split(/\s+/).filter(Boolean).every((w) => {
      const [k, v] = w.includes(":") ? [w.slice(0, w.indexOf(":")), w.slice(w.indexOf(":") + 1)] : ["", w];
      if (k === "from") return (m.from.name + " " + m.from.email).toLowerCase().includes(v);
      if (k === "is") return v === "unread" ? m.unread : v === "starred" ? m.starred : true;
      if (k === "has") return v.startsWith("att") ? !!m.attachments?.length : v === "git" ? !!m.git : true;
      if (k === "repo") return !!m.git && m.git.repo.includes(v);
      return (m.subject + " " + m.snippet + " " + m.from.name + " " + m.from.email).toLowerCase().includes(w);
    });
  }
  function threadList() {
    const list = M.messages.filter((m) => inScope(m) && matchQuery(m, S.q));
    return M.threads(list).filter((t) =>
      (!S.f.unread || t.unread || t.thread === S.thread) && (!S.f.starred || t.starred) &&
      (!S.f.att || SMART.att[2](t)) && (!S.f.git || SMART.git[2](t)) &&
      [...S.smart].every((k) => SMART[k][2](t)));
  }
  /** Письма открытого треда, от старых к новым */
  function threadMsgs(id = S.thread) {
    const all = M.thread(id);
    return S.folder === "trash" || S.folder === "spam" ? all : all.filter((m) => m.folder !== "trash");
  }
  const curMsg = () => { const l = threadMsgs(); return l.find((m) => m.id === S.msg) || l.filter((m) => !m.draft).pop() || l[l.length - 1]; };
  const unread = (acc, folder = "inbox") => M.unreadCount(acc, folder);

  // ============================================================ журнал почты
  function log(text, kind = "") { S.log.push({ t: fmtTime(GS.NOW) + ":" + String(seq % 60).padStart(2, "0"), text, kind }); }
  [["IMAP imap.gmail.com:993 подключено, TLS 1.3", ""], ["Вход выполнен: Northwind", "ok"], ["SELECT INBOX: 13 писем", ""], ["IDLE: ждём новые письма", ""]].forEach(([t, k]) => { seq += 2; log(t, k); });

  // ============================================================ действия
  const undo = (title, back) => toast(title, "", "ok", 5000, { label: "Отменить", onClick: () => { back(); render(); } });
  function nextAfter(id) {
    const l = threadList(), i = l.findIndex((t) => t.thread === id);
    return (l[i + 1] || l[i - 1] || {}).thread || null;
  }
  function openThread(id, msgId) {
    if (S.thread !== id) { S.expanded.clear(); S.collapsed.clear(); S.quote.clear(); if (S.inline) closeComposer("inline"); }
    S.thread = id; S.msg = msgId || null;
    const ms = threadMsgs(id);
    ms.forEach((m) => { if (m.unread) S.expanded.add(m.id); });
    if (!S.msg && ms.length) S.msg = (ms.find((m) => m.unread) && ms.filter((m) => m.unread).pop() || ms.filter((m) => !m.draft).pop() || ms[0]).id;
    ms.forEach((m) => { m.unread = false; });
    S.follow = true; S.bottomTab = "mail";
  }
  function moveThread(id, folder, title) {
    const nx = nextAfter(id), ms = M.thread(id).filter((m) => (S.label || S.folder === "starred" ? m.folder !== "sent" && m.folder !== "drafts" : m.folder === S.folder));
    const was = ms.map((m) => [m, m.folder]);
    ms.forEach((m) => { m.folder = folder; });
    log(`MOVE ${ms.length} → ${folder}`);
    S.thread = null; if (nx) openThread(nx);
    undo(title, () => { was.forEach(([m, f]) => { m.folder = f; }); openThread(id); });
  }
  function syncAccount(id, done) {
    if (S.sync[id] != null) return;
    const a = M.acc(id); S.sync[id] = 0;
    log(`Получаем почту: ${a.name}`); render();
    const tick = setInterval(() => {
      if (!M.acc(id)) { clearInterval(tick); return; }
      S.sync[id] += 25;
      if (S.sync[id] >= 100) {
        clearInterval(tick); delete S.sync[id]; a.syncedAt = GS.NOW.toISOString();
        log(`${a.name}: обновлено`, "ok");
        if (id === "work" && !msg("w20")) arrive();
        done && done();
      }
      render();
    }, 260);
  }
  function arrive() {
    M.messages.push({ id: "w20", account: "work", folder: "inbox", thread: "t-fix", from: M.people.marina, to: [{ name: M.me.name, email: M.acc("work").email }], date: nowIso(), unread: true, labels: ["team"],
      subject: "Починила e2e на checkout", snippet: "Селектор поправила, CI зелёный. Посмотри ветку main, там коммит a41be07 и правка сверху.",
      git: { repo: "northwind-web", branch: "main", sha: "a41be07" },
      body: "<p>Селектор поправила, CI зелёный. Посмотри <code>main</code>: коммит <code>a41be07</code> и правка сверху.</p><p>Марина</p>" });
    sortMsgs();
    toast("Марина Ковалёва", "Починила e2e на checkout", "inf", 8000, { label: "Открыть письмо", onClick: () => { goMail("work", "inbox", "t-fix"); } });
  }
  function goMail(acc, folder = "inbox", thread = null) {
    S.mode = "mail"; S.acc = acc; S.accs = null; S.folder = folder; S.label = null; S.q = ""; S.back = null;
    Object.keys(S.f).forEach((k) => { S.f[k] = false; });
    S.labels.clear(); S.smart.clear();
    const l = threadList();
    S.thread = null;
    if (thread) openThread(thread); else if (l.length && acc !== "*" && !S.sync[acc]) { const first = l.find((t) => !t.unread) || null; if (first) openThread(first.thread); }
    V.onNav && V.onNav("mail"); render();
  }
  function goRepo(id, link) {
    S.mode = "repo"; S.repo = id; S.bq = ""; S.hlBranch = null; S.file = 0; S.back = null;
    const cs = M.commitsBy[id];
    const short = (n) => n.replace(/^(origin|kenjiw)\//, "");
    let c = null;
    if (link) {
      const br = link.git.branch, tag = link.git.tag;
      c = cs.find((x) => x.sha === link.git.sha) || cs.find((x) => x.refs.some((r) => (br && (r.n === br || short(r.n) === br)) || (tag && r.n === tag)));
      S.hlBranch = br || tag || null; S.back = link.id;
    }
    S.commit = (c || cs.find((x) => x.refs.some((r) => r.t === "head")) || cs[0]).sha;
    S.follow = true;
    V.onNav && V.onNav("repo"); render();
  }

  const ACT = {
    // --- навигация
    group: (id) => { const g = M.tree.find((n) => n.id === id); g.open = !g.open; },
    repo: (id) => { goRepo(id); },
    acc: (id) => { goMail(id); },
    accToggle: (id) => { S.openAcc.has(id) ? S.openAcc.delete(id) : S.openAcc.add(id); },
    folder: (arg) => { const [a, f] = arg.split("|"); goMail(a, f); },
    label: (arg) => { const [a, l] = arg.split("|"); goMail(a, "inbox"); S.label = l; S.thread = null; const t = threadList()[0]; if (t) openThread(t.thread); },
    thread: (id) => { const t = threadMsgs(id); if (t.length === 1 && t[0].draft) { resumeDraft(t[0]); return; } openThread(id); },
    msgRow: (id) => { const m = msg(id); if (m.draft) { openThread(m.thread, id); resumeDraft(m); return; } openThread(m.thread, id); },
    msgSel: (id) => { const m = msg(id); if (m.draft) { resumeDraft(m); return; } S.msg = id; S.follow = true; },
    msgStep: (d) => { const l = threadMsgs(), i = l.indexOf(curMsg()) + Number(d); if (l[i]) ACT.msgSel(l[i].id); },
    toggleMsg: (id) => { const ms = threadMsgs(), open = isOpen(msg(id), ms); if (open) { S.expanded.delete(id); S.collapsed.add(id); } else { S.collapsed.delete(id); S.expanded.add(id); } },
    quote: (id) => { S.quote.has(id) ? S.quote.delete(id) : S.quote.add(id); },
    commit: (sha) => { S.commit = sha; S.file = 0; S.hlBranch = null; },
    file: (i) => { S.file = Number(i); },
    branch: (n) => { const c = M.commitsBy[S.repo].find((x) => x.refs.some((r) => r.n === n)); S.hlBranch = n; if (c) { S.commit = c.sha; S.follow = true; } },
    openGit: (id) => { const m = msg(id); goRepo(m.git.repo, m); },
    backMail: () => { const m = msg(S.back); goMail(m.account, m.folder, m.thread); },
    dropBack: () => { S.back = null; },
    openMail: (id) => { const m = msg(id); goMail(m.account, m.folder, m.thread); },
    bottomTab: (t) => { S.bottomTab = t; },
    view: (t) => { S.view = t; },
    density: (t) => { S.density = t; },
    gitStub: (name) => { toast(name, "В макете git-команды не выполняются", "inf"); },
    fetchRepo: (name) => { toast(`${name}: новых коммитов нет`, M.repos[S.repo].name, "ok"); },
    // --- фильтры
    filter: (k) => { S.f[k] = !S.f[k]; },
    clearFilters: () => { S.q = ""; Object.keys(S.f).forEach((k) => { S.f[k] = false; }); S.smart.clear(); S.labels.clear(); S.accs = null; },
    // --- письма
    star: (id) => { const ms = M.thread(id), on = ms.some((m) => m.starred); if (on) ms.forEach((m) => { m.starred = false; }); else ms[ms.length - 1].starred = true; },
    archive: (id) => { id = id || S.thread; if (id) moveThread(id, "archive", "Письмо в архиве"); },
    trash: (id) => { id = id || S.thread; if (id) moveThread(id, "trash", "Письмо в корзине"); },
    markUnread: (id) => { id = id || S.thread; if (!id) return; const ms = M.thread(id).filter((m) => m.folder === "inbox" && !isMine(m)); const l = ms[ms.length - 1]; if (!l) return; l.unread = !l.unread; if (l.unread && S.thread === id) S.thread = null; },
    moveMenu: (id, el) => { id = id || S.thread; const a = M.acc(M.thread(id)[0].account), r = el.getBoundingClientRect();
      menu(r.left, r.bottom + 4, [{ header: "Переместить в" }, ...a.folders.filter((f) => !["starred", "sent", "drafts", S.folder].includes(f.id)).map((f) => ({ label: f.name, icon: f.icon, onClick: () => { moveThread(id, f.id, `Перемещено: ${f.name}`); render(); } }))]); return false; },
    labelMenu: (id, el) => { id = id || S.thread; const ms = M.thread(id), l = ms[ms.length - 1], a = M.acc(l.account), r = el.getBoundingClientRect();
      if (!a.labels.length) { toast("В этой учётке нет меток", "Создайте метку в настройках учётки", "inf"); return false; }
      menu(r.left, r.bottom + 4, [{ header: "Метки" }, ...a.labels.map((x) => { const on = ms.some((m) => m.labels.includes(x.id)); return { label: x.name, icon: on ? "check" : "label", onClick: () => { ms.forEach((m) => { m.labels = m.labels.filter((y) => y !== x.id); }); if (!on) ms.filter((m) => !m.draft).forEach((m) => { m.labels.push(x.id); }); render(); } }; })]); return false; },
    moreMsg: (id, el) => { const r = el.getBoundingClientRect(); menu(r.left, r.bottom + 4, msgMenu(id)); return false; },
    attach: (arg, el) => { const [id, i] = arg.split("|"), a = msg(id).attachments[i], r = el.getBoundingClientRect();
      const items = [{ label: "Открыть", icon: "external", onClick: () => toast("Файл открыт", a.name) }, { label: "Сохранить как…", icon: "download", onClick: () => toast("Сохранено в «Загрузки»", a.name) }];
      if (a.type === "patch") items.unshift({ label: "Применить к репозиторию…", icon: "patch", onClick: () => applyPatch(id, a) }, "-");
      menu(r.left, r.bottom + 4, items); return false; },
    patch: (id) => { applyPatch(id, msg(id).attachments.find((a) => a.type === "patch")); return false; },
    // --- ответы и новые письма
    compose: () => { openComposer({ kind: "new", acc: S.acc === "*" ? "work" : S.acc }, "main"); },
    reply: (id) => { startReply("reply", id); }, replyAll: (id) => { startReply("all", id); }, forward: (id) => { startReply("fwd", id); },
    cmpClose: (_, el) => { leaveComposer(slotOf(el)); },
    // --- учётки
    sync: (id) => { id = id || S.acc; if (id === "*") M.accounts.forEach((a) => syncAccount(a.id)); else syncAccount(id); return false; },
    addMenu: (_, el) => { const r = el.getBoundingClientRect(); menu(r.left, r.bottom + 4, addItems()); return false; },
    addMail: () => { openWizard(); },
    accSettings: (id) => { accSettings(id || S.acc); return false; },
    accMenu: (id, el) => { const r = el.getBoundingClientRect(); menu(r.left, r.bottom + 4, accItems(id)); return false; },
    keys: () => { keysHelp(); return false; },
    menuRepo: (k, el) => { const r = el.getBoundingClientRect(); const X = { repo: ["Открыть папку…", "Клонировать…", "Создать репозиторий…"], local: ["Stage all", "Stash…", "Discard…"], branch: ["Создать ветку…", "Переключиться…", "Merge…", "Rebase…"] }[k];
      menu(r.left, r.bottom + 4, X.map((l) => ({ label: l, onClick: () => ACT.gitStub(l.replace("…", "")) }))); return false; },
  };

  // ============================================================ меню
  const addItems = () => [
    { label: "Добавить репозиторий…", icon: "repo", onClick: () => ACT.gitStub("Добавить репозиторий") },
    { label: "Клонировать репозиторий…", icon: "download", onClick: () => ACT.gitStub("Клонировать репозиторий") },
    { label: "Добавить почту…", icon: "mail", onClick: () => { openWizard(); render(); } }, "-",
    { label: "Новая группа", icon: "folder", onClick: () => { M.tree.push({ type: "group", id: "g" + ++seq, name: "Новая группа", open: true, children: [] }); render(); } },
  ];
  function accItems(id) {
    const a = M.acc(id);
    return [
      { label: "Получить почту", icon: "fetch", onClick: () => syncAccount(id) },
      { label: "Написать письмо", icon: "pen", kbd: "C", onClick: () => { openComposer({ kind: "new", acc: id }, "main"); render(); } },
      { label: "Отметить всё прочитанным", icon: "mail-open", onClick: () => { const ms = M.messages.filter((m) => m.account === id && m.unread); ms.forEach((m) => { m.unread = false; }); render(); undo(`Прочитано: ${plural(ms.length, "письмо", "письма", "писем")}`, () => ms.forEach((m) => { m.unread = true; })); } }, "-",
      { label: "Переименовать…", icon: "pen", onClick: () => renameAcc(a) },
      { label: "Настройки учётки…", icon: "settings", onClick: () => accSettings(id) }, "-",
      { label: "Удалить учётку…", icon: "trash", danger: true, onClick: () => removeAcc(a) },
    ];
  }
  function msgMenu(id) {
    const m = msg(id), t = m.thread;
    return [
      { label: "Ответить", icon: "reply", kbd: "R", onClick: () => { startReply("reply", id); render(); } },
      { label: "Ответить всем", icon: "reply-all", kbd: "A", onClick: () => { startReply("all", id); render(); } },
      { label: "Переслать", icon: "forward", kbd: "F", onClick: () => { startReply("fwd", id); render(); } }, "-",
      { label: M.thread(t).some((x) => x.starred) ? "Снять пометку" : "Пометить", icon: "star", kbd: "S", onClick: () => { ACT.star(t); render(); } },
      { label: "Прочитано / не прочитано", icon: "mail", kbd: "U", onClick: () => { ACT.markUnread(t); render(); } },
      { label: "В архив", icon: "archive", kbd: "E", onClick: () => { ACT.archive(t); render(); } },
      ...(m.git ? ["-", { label: "Открыть в репозитории", icon: "branch", kbd: "G", onClick: () => { ACT.openGit(id); } }] : []), "-",
      { label: "Удалить", icon: "trash", kbd: "Del", danger: true, onClick: () => { ACT.trash(t); render(); } },
    ];
  }
  const CTX = {
    acc: accItems, tree: addItems,
    repo: (id) => [{ label: "Открыть", icon: "repo", onClick: () => goRepo(id) }, { label: "Fetch", icon: "fetch", onClick: () => ACT.gitStub("Fetch") }, "-", ...addItems()],
    thread: (id) => msgMenu(M.thread(id).filter((m) => !m.draft).pop()?.id || M.thread(id)[0].id),
    msg: (id) => msgMenu(id),
  };

  // ============================================================ диалоги учётки
  const confirmFoot = (label, cls = "p") => `<span class="grow"></span><button class="btn" data-no>Отмена</button><button class="btn ${cls}" data-primary>${label}</button>`;
  function wire(d, ok) { d.foot.querySelector("[data-no]").onclick = d.close; d.foot.querySelector("[data-primary]").onclick = () => { if (ok() !== false) { d.close(); render(); } }; }
  function renameAcc(a) {
    const d = dialog({ title: "Переименовать учётку", icon: "mail", width: 420, body: `<div class="field"><label for="rn">Название в дереве</label><input id="rn" class="inp" value="${esc(a.name)}"></div>`, footer: confirmFoot("Переименовать") });
    const i = $("#rn", d.root); setTimeout(() => i.select(), 40);
    wire(d, () => { if (!i.value.trim()) { i.classList.add("err"); return false; } a.name = i.value.trim(); });
  }
  function removeAcc(a) {
    const n = M.messages.filter((m) => m.account === a.id).length;
    const d = dialog({ title: "Удалить учётку", icon: "trash", width: 460, body: `<div>Удалить «${esc(a.name)}» из GitStream?</div><div class="sec">С этого компьютера уйдут ${plural(n, "письмо", "письма", "писем")} и пароль. На почтовом сервере всё останется.</div>`, footer: confirmFoot("Удалить учётку", "d") });
    wire(d, () => {
      const drop = (l) => { const i = l.findIndex((x) => x.type === "mail" && x.id === a.id); if (i >= 0) l.splice(i, 1); l.forEach((x) => x.children && drop(x.children)); };
      drop(M.tree); M.accounts.splice(M.accounts.indexOf(a), 1);
      for (let i = M.messages.length - 1; i >= 0; i--) if (M.messages[i].account === a.id) M.messages.splice(i, 1);
      V.onRemove && V.onRemove(a.id);
      toast("Учётка удалена", a.name);
      if (S.acc === a.id) { if (M.accounts[0]) goMail(M.accounts[0].id); else goRepo("gitstream"); }
    });
  }
  const LANES = [1, 2, 3, 4, 5, 6].map((n) => `var(--l${n})`);
  const swatches = (c, attr) => `<div class="row" role="radiogroup" aria-label="Цвет учётки">${LANES.map((l, i) => `<button type="button" class="swatch ${l === c ? "on" : ""}" style="--c:${l}" ${attr}="${l}" aria-label="Цвет ${i + 1}"></button>`).join("")}</div>`;
  const PERIOD = { "30": "30 дней", "90": "3 месяца", all: "Все письма" };
  function accSettings(id) {
    const a = M.acc(id), p = prov(a), s = a.server || p; let color = a.color, period = a.period || "90";
    const d = dialog({ title: "Настройки учётки", sub: a.email, icon: "settings", width: 520, footer: confirmFoot("Сохранить"), body: `
      ${a.status === "warn" ? `<div class="note warn">${icon("alert")}<div class="grow"><b>${esc(a.statusText)}</b><div>Создайте новый пароль на сайте почты и введите его здесь.</div><div class="row" style="margin-top:8px"><input class="inp grow" type="password" data-newpass placeholder="Новый пароль приложения"><button class="btn" data-savepass>Обновить пароль</button></div></div></div>` : ""}
      <div class="field"><label for="as-n">Название в дереве</label><input id="as-n" class="inp" value="${esc(a.name)}"></div>
      <div class="field"><label>Цвет</label><div data-sw>${swatches(color, "data-c")}</div></div>
      <div class="field"><label>Хранить на компьютере</label><div class="seg" data-pr>${Object.entries(PERIOD).map(([k, v]) => `<button data-p="${k}" class="${k === period ? "on" : ""}">${v}</button>`).join("")}</div></div>
      <label class="row"><input type="checkbox" class="sw" data-nt ${a.notif === false ? "" : "checked"}> Уведомлять о новых письмах</label>
      <div class="field"><label for="as-s">Подпись</label><textarea id="as-s" class="inp" rows="2">${esc(a.sign ?? M.me.name)}</textarea></div>
      <div class="srv mono"><span>IMAP</span><span>${esc(s.imap.host)}:${s.imap.port}</span><span>${esc(s.imap.sec)}</span><span>SMTP</span><span>${esc(s.smtp.host)}:${s.smtp.port}</span><span>${esc(s.smtp.sec)}</span></div>` });
    d.body.addEventListener("click", (e) => {
      const c = e.target.closest("[data-c]"), pr = e.target.closest("[data-p]");
      if (c) { color = c.dataset.c; $("[data-sw]", d.body).innerHTML = swatches(color, "data-c"); }
      if (pr) { period = pr.dataset.p; $$("[data-p]", d.body).forEach((b) => b.classList.toggle("on", b === pr)); }
      if (e.target.closest("[data-savepass]")) { const i = $("[data-newpass]", d.body); if (!i.value) { i.classList.add("err"); i.focus(); return; } a.status = "ok"; a.statusText = ""; $(".note", d.body).remove(); toast("Пароль обновлён", a.name); render(); }
    });
    wire(d, () => { a.name = $("#as-n", d.body).value.trim() || a.name; a.color = color; a.period = period; a.notif = $("[data-nt]", d.body).checked; a.sign = $("#as-s", d.body).value; toast("Настройки сохранены", a.name); });
  }
  const KEYS = [["J / ↓", "Следующее письмо"], ["K / ↑", "Предыдущее письмо"], ["R", "Ответить"], ["A", "Ответить всем"], ["F", "Переслать"], ["C", "Написать письмо"], ["Ctrl+Enter", "Отправить"], ["E", "В архив"], ["Del", "Удалить"], ["S", "Пометить"], ["U", "Прочитано / не прочитано"], ["G", "Открыть в репозитории"], ["/", "Поиск"], ["Esc", "Закрыть верхнее окно"]];
  function keysHelp() { dialog({ title: "Горячие клавиши почты", icon: "keyboard", width: 420, footer: false, body: `<div class="keys">${KEYS.concat(V.keys || []).map(([k, l]) => `<span>${l}</span><span class="kbd">${k}</span>`).join("")}</div>` }); }
  function applyPatch(id, a) {
    const m = msg(id), target = m.git?.repo || S.repo, r = M.repos[target];
    const d = dialog({ title: "Применить патч", icon: "patch", width: 500, footer: `<span class="cmd trunc">git am ${esc(a.name)}</span>` + confirmFoot("Применить патч"), body: `
      <div class="field"><label for="pt">Репозиторий</label><select id="pt" class="inp">${Object.values(M.repos).map((x) => `<option value="${x.id}" ${x.id === target ? "selected" : ""}>${x.name}, ветка ${x.branch}</option>`).join("")}</select></div>
      <div class="sec">Коммит появится на текущей ветке, автором останется ${esc(m.from.name)}. ${r.changes ? "Незакоммиченные файлы не изменятся." : ""}</div>` });
    wire(d, () => {
      const rid = $("#pt", d.body).value, cs = M.commitsBy[rid], hc = cs.find((c) => c.refs.some((x) => x.t === "head")), ref = hc.refs.find((x) => x.t === "head");
      hc.refs = hc.refs.filter((x) => x !== ref);
      const c = { sha: "d4a" + (1000 + ++seq).toString(16) + "f", parents: [hc.sha], msg: a.name.replace(/^\d+-|\.patch$/g, "").replace(/-/g, " "), author: m.from.name, date: GS.NOW.toISOString(), refs: [ref], unpushed: true };
      cs.unshift(c); M.repos[rid].ahead++;
      goRepo(rid, { id, git: { sha: c.sha, branch: ref.n } });
      toast("Патч применён", `${c.sha} на ветке ${ref.n}`);
    });
  }

  // ============================================================ редактор письма
  const slotOf = (el) => (S.inline && S.inline.el.contains(el) ? "inline" : "main");
  const plain = (html) => { const d = document.createElement("div"); d.innerHTML = html; return d.textContent.replace(/\s+/g, " ").trim(); };
  function startReply(kind, id) {
    const m = id ? msg(id) : curMsg(); if (!m) return;
    const me = M.acc(m.account).email, base = isMine(m) && kind !== "fwd" ? m.to : [m.from];
    const others = [...m.to, ...(m.cc || [])].filter((p) => p.email !== me && !base.some((b) => b.email === p.email));
    S.msg = m.id;
    openComposer({ kind, acc: m.account, thread: kind === "fwd" ? null : m.thread, parent: m.id,
      to: kind === "fwd" ? [] : base.slice(), cc: kind === "all" ? others : [],
      subject: (kind === "fwd" ? "Fwd: " : "Re: ") + m.subject.replace(/^(Re|Fwd): /, ""), quote: m, atts: kind === "fwd" ? (m.attachments || []).slice() : [] }, V.inline === false ? "main" : "inline");
  }
  function resumeDraft(m) {
    const par = m.parents && msg(m.parents[0]);
    openComposer({ kind: par ? "reply" : "new", acc: m.account, thread: par ? m.thread : null, parent: par?.id, to: m.to.slice(), cc: (m.cc || []).slice(), subject: m.subject, body: m.body, draft: m.id, atts: (m.attachments || []).slice() }, par && V.inline !== false ? "inline" : "main");
  }
  function openComposer(o, slot) {
    if (S[slot]) { if (slot === "main" && o.kind === "new" && !S.main.dirty()) { S.main.focus(); return; } leaveComposer(slot, true); }
    const c = { to: [], cc: [], bcc: [], atts: [], subject: "", body: "", ...o, showCc: !!(o.cc && o.cc.length) };
    const a = M.acc(c.acc);
    const body = c.body || `<p><br></p><p>${esc(a.sign ?? M.me.name)}</p>`;
    c.el = h`<section class="cmp" aria-label="Письмо"><div class="cmp-h"></div><div class="cmp-bar">
      ${[["bold", "bold", "Жирный"], ["italic", "italic", "Курсив"], ["insertUnorderedList", "list-ul", "Список"], ["formatBlock", "code", "Код"]].map(([k, i, t]) => `<button class="btn g ib sm" data-cf="${k}" title="${t}" aria-label="${t}">${icon(i)}</button>`).join("")}
      <span class="sep"></span><button class="btn g sm" data-catt title="Файл или патч из коммита">${icon("clip")} Прикрепить</button></div>
      <div class="cmp-t mail-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Текст письма">${body}</div>
      ${c.quote ? `<details class="cmp-q"><summary>Цитата: ${esc(c.quote.from.name)}</summary><div class="mail-body"><blockquote>${c.quote.body}</blockquote></div></details>` : ""}
      <div class="cmp-a"></div><div class="cmp-f"></div></section>`;
    c.text = $(".cmp-t", c.el); const clean = c.text.innerHTML;
    c.dirty = () => c.text.innerHTML !== clean || (c.kind === "new" && (c.to.length > 0 || !!c.subject)) || c.atts.length > (o.atts?.length || 0);
    c.focus = () => { if (c.kind === "new" || c.kind === "fwd") $("[data-chip=to]", c.el)?.focus(); else { c.text.focus(); const r = document.createRange(); r.setStart(c.text.firstChild || c.text, 0); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } };
    const chips = (k) => c[k].map((p, i) => `<span class="pchip ${valid(p) ? "" : "bad"}" title="${esc(p.email)}">${esc(p.name || p.email)}<button data-cdel="${k}|${i}" aria-label="Убрать ${esc(p.name || p.email)}">${icon("x", "s12")}</button></span>`).join("");
    const line = (k, l, extra = "") => `<div class="cmp-l"><span class="lb">${l}</span><div class="chips">${chips(k)}<input data-chip="${k}" list="gs-people" aria-label="${l}" placeholder="${c[k].length ? "" : "Имя или адрес"}"></div>${extra}</div>`;
    c.head = () => {
      const ac = M.acc(c.acc);
      $(".cmp-h", c.el).innerHTML = `
        <div class="cmp-l"><span class="lb">От</span><button class="btn g sm from" data-cfrom><span class="dot" style="background:${ac.color}"></span>${esc(ac.name)} <span class="muted trunc">${esc(ac.email)}</span>${icon("chev-d", "s12")}</button></div>
        ${line("to", "Кому", c.showCc ? "" : `<button class="btn g sm" data-ccc>Копия</button>`)}
        ${c.showCc ? line("cc", "Копия") + line("bcc", "Скрытая") : ""}
        <div class="cmp-l"><span class="lb">Тема</span><input class="subj" data-csubj value="${esc(c.subject)}" aria-label="Тема"></div>`;
      const s = prov(ac).id === "imap" && ac.server ? ac.server.smtp : prov(ac).smtp, n = c.to.length + c.cc.length + c.bcc.length;
      $(".cmp-f", c.el).innerHTML = `<button class="btn p" data-csend title="Ctrl+Enter">${icon("send")} Отправить</button>
        ${c.thread && c.kind !== "new" ? `<button class="btn" data-csend="archive">Отправить и в архив</button>` : ""}
        <button class="btn g" data-cdraft>В черновики</button><span class="cmd mono trunc grow">${esc(s.host)}:${s.port}${n ? ", " + plural(n, "получатель", "получателя", "получателей") : ""}</span>
        <button class="btn g ib" data-cdrop title="Удалить черновик" aria-label="Удалить черновик">${icon("trash")}</button>`;
      $(".cmp-a", c.el).innerHTML = c.atts.map((x, i) => attChip(x, `data-catdel="${i}"`, true)).join("");
      V.onComposer && V.onComposer(c);
    };
    const add = (k, v) => { v = v.trim().replace(/[,;]$/, ""); if (!v) return; const known = people().find((p) => p.name.toLowerCase() === v.toLowerCase() || p.email === v); c[k].push(known || { name: "", email: v }); c.head(); $(`[data-chip=${k}]`, c.el).focus(); };
    const take = () => $$("[data-chip]", c.el).forEach((i) => { if (i.value.trim()) add(i.dataset.chip, i.value); });
    c.el.addEventListener("keydown", (e) => {
      const k = e.target.dataset?.chip;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); take(); send(); return; }
      if (k && ["Enter", ",", ";"].includes(e.key) && e.target.value.trim()) { e.preventDefault(); add(k, e.target.value); }
      if (k && e.key === "Backspace" && !e.target.value && c[k].length) { c[k].pop(); c.head(); $(`[data-chip=${k}]`, c.el).focus(); }
    });
    c.el.addEventListener("change", (e) => { const k = e.target.dataset?.chip; if (k && people().some((p) => p.name === e.target.value)) add(k, e.target.value); });
    c.el.addEventListener("input", (e) => { if (e.target.matches("[data-csubj]")) { c.subject = e.target.value; V.onComposer && V.onComposer(c); } });
    c.el.addEventListener("mousedown", (e) => { if (e.target.closest("[data-cf]")) e.preventDefault(); });
    c.el.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) { if (e.target.closest(".chips")) $("input", e.target.closest(".chips")).focus(); return; }
      const r = b.getBoundingClientRect(), D = b.dataset;
      if ("cf" in D) { c.text.focus(); document.execCommand(D.cf, false, D.cf === "formatBlock" ? "pre" : undefined); }
      else if ("cdel" in D) { const [k, i] = D.cdel.split("|"); c[k].splice(i, 1); c.head(); }
      else if ("ccc" in D) { take(); c.showCc = true; c.head(); $("[data-chip=cc]", c.el).focus(); }
      else if ("cfrom" in D) menu(r.left, r.bottom + 4, M.accounts.map((x) => ({ label: `${x.name}, ${x.email}`, icon: x.id === c.acc ? "check" : "mail", onClick: () => { c.acc = x.id; c.head(); } })));
      else if ("catt" in D) { const cs = M.commitsBy.gitstream.slice(0, 3); menu(r.left, r.bottom + 4, [{ label: "Файл…", icon: "file", onClick: () => { c.atts.push({ name: "zametki.pdf", size: "84 КБ", type: "pdf" }); c.head(); } }, "-", { header: "Патч из коммита, gitstream" }, ...cs.map((x) => ({ label: `${x.sha} ${x.msg.slice(0, 42)}`, icon: "commit", onClick: () => { c.atts.push({ name: `0001-${x.msg.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 34)}.patch`, size: "3 КБ", type: "patch" }); c.head(); } }))]); }
      else if ("catdel" in D) { c.atts.splice(D.catdel, 1); c.head(); }
      else if ("csend" in D) { take(); send(D.csend === "archive"); }
      else if ("cdraft" in D) { saveDraft(c); close(); render(); }
      else if ("cdrop" in D) { if (c.draft) drop(c.draft); close(); toast("Черновик удалён", c.subject); render(); }
    });
    const close = () => { closeComposer(S.inline === c ? "inline" : "main"); };
    function send(arch) {
      const all = [...c.to, ...c.cc, ...c.bcc];
      if (!all.length || !all.every(valid)) { const i = $("[data-chip=to]", c.el); i.closest(".cmp-l").classList.add("err"); i.focus(); toast(all.length ? "Проверьте адреса" : "Добавьте получателя", all.length ? "Адрес, отмеченный красным, записан с ошибкой" : "Поле «Кому» пустое", "er"); return; }
      const id = "s" + ++seq, ac = M.acc(c.acc);
      if (c.draft) drop(c.draft);
      const m = { id, parents: c.parent && c.thread ? [c.parent] : undefined, account: c.acc, folder: "sent", thread: c.thread || "t-" + id, from: { name: M.me.name, email: ac.email }, to: c.to, cc: c.cc, date: nowIso(), unread: false, labels: [], subject: c.subject || "Без темы", snippet: plain(c.text.innerHTML).slice(0, 110), attachments: c.atts.length ? c.atts : undefined, body: c.text.innerHTML };
      M.messages.push(m); sortMsgs(); close(); log(`SMTP ${prov(ac).smtp.host}: принято, ${plural(all.length, "получатель", "получателя", "получателей")}`, "ok");
      if (arch) ACT.archive(c.thread); else if (c.thread === S.thread && S.thread) { S.msg = id; S.expanded.add(id); S.follow = true; }
      toast("Письмо отправлено", c.to.map((p) => p.name || p.email).join(", "), "ok", 5000, { label: "Отменить", onClick: () => { drop(id); if (S.msg === id) S.msg = null; openComposer({ ...o, to: c.to, cc: c.cc, subject: c.subject, body: m.body, atts: c.atts }, c.kind === "new" || V.inline === false ? "main" : "inline"); render(); } });
      render();
    }
    S[slot] = c; c.head(); S.bottomTab = "mail";
    V.onOpenComposer && V.onOpenComposer(slot);
    setTimeout(() => c.focus(), 40);
  }
  const drop = (id) => { const i = M.messages.findIndex((m) => m.id === id); if (i >= 0) M.messages.splice(i, 1); };
  const valid = (p) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email);
  const people = () => Object.values(M.people);
  function saveDraft(c) {
    if (c.draft) drop(c.draft);
    const id = "d" + ++seq;
    M.messages.push({ id, draft: true, parents: c.parent && c.thread ? [c.parent] : undefined, account: c.acc, folder: "drafts", thread: c.thread || "t-" + id, from: { name: M.me.name, email: M.acc(c.acc).email }, to: c.to, cc: c.cc, date: nowIso(), unread: false, labels: [], subject: c.subject || "Без темы", snippet: plain(c.text.innerHTML).slice(0, 110), body: c.text.innerHTML, attachments: c.atts.length ? c.atts : undefined });
    sortMsgs(); toast("Сохранено в черновиках", c.subject || "Без темы");
  }
  function closeComposer(slot) { const c = S[slot]; if (!c) return; c.el.remove(); S[slot] = null; V.onCloseComposer && V.onCloseComposer(slot, c); }
  function leaveComposer(slot) { const c = S[slot]; if (!c) return; if (c.dirty()) saveDraft(c); closeComposer(slot); }

  // ============================================================ куски интерфейса
  const lblChip = (l) => `<span class="lchip" style="--c:${l.color}">${esc(l.name)}</span>`;
  const labelsHtml = (m) => (m.labels || []).map((id) => labelOf(m, id)).filter(Boolean).map(lblChip).join("");
  const gitRef = (g) => (g.pr ? `PR #${g.pr}` : g.issue ? `Issue #${g.issue}` : g.tag || (g.sha ? g.sha : g.branch || g.path?.split("/").pop()));
  const gitChip = (g) => `<span class="chip ${g.pr || g.issue ? "stc" : g.tag ? "tag" : "loc"}" title="${esc(g.repo)}">${esc(gitRef(g))}</span>`;
  const people3 = (t) => { const n = t.participants.map((p) => (M.accounts.some((a) => a.email === p.email) ? "Вы" : p.name.split(" ")[0])); return t.participants.length === 1 ? t.participants[0].name : n.slice(0, 3).join(", ") + (n.length > 3 ? "…" : ""); };
  const hasAtt = (t) => t.messages.some((m) => m.attachments?.length);
  const gitOf = (t) => (t.messages.find((m) => m.git?.pr || m.git?.issue) || t.messages.find((m) => m.git))?.git;
  const starBtn = (t, on) => `<button class="star ${on ? "on" : ""}" data-act="star" data-arg="${t}" title="${on ? "Снять пометку" : "Пометить"} (S)" aria-label="Пометить">${icon("star", on ? "fill" : "")}</button>`;
  const curAttr = (on) => (on ? 'data-cur aria-current="true"' : "");
  const EXT = { pdf: ["PDF", "var(--rd)"], xls: ["XLS", "var(--gr)"], img: ["PNG", "var(--pu)"], txt: ["TXT", "var(--t2)"], patch: ["GIT", "var(--ac)"] };
  const attChip = (a, attr, del) => `<button class="attach" ${attr} title="${del ? "Убрать вложение" : esc(a.name)}"><span class="ext" style="--c:${EXT[a.type]?.[1] || "var(--t2)"}">${EXT[a.type]?.[0] || "FILE"}</span><span class="col" style="text-align:left"><span class="trunc">${esc(a.name)}</span><span class="muted">${a.size}</span></span>${del ? icon("x", "s12") : ""}</button>`;

  /** Плотная строка письма (26px) — варианты A и D */
  function rowDense(t) {
    const m = t.last, on = t.thread === S.thread, g = gitOf(t);
    return `<div class="mrow ${t.unread ? "un" : ""} ${on ? "sel" : ""}" ${curAttr(on)} data-act="thread" data-arg="${t.thread}" data-ctx="thread|${t.thread}">
      <span class="ud"></span>${starBtn(t.thread, t.starred)}
      ${S.acc === "*" ? `<span class="abar" style="background:${M.acc(m.account).color}" title="${esc(M.acc(m.account).name)}"></span>` : ""}
      <span class="who trunc">${esc(S.folder === "sent" || S.folder === "drafts" ? "→ " + m.to.map((p) => p.name || p.email).join(", ") : people3(t))}</span>${t.count > 1 ? `<span class="cn">${t.count}</span>` : ""}
      ${g ? gitChip(g) : ""}${labelsHtml(m)}<span class="sj trunc">${esc(m.subject)} <span class="sn">${esc(m.snippet)}</span></span>
      ${hasAtt(t) ? icon("clip", "s12 muted") : ""}<span class="dt mono">${fmtDate(m.date)}</span></div>`;
  }
  /** Просторная карточка письма — варианты B, C и E */
  function rowCard(t) {
    const m = t.last, on = t.thread === S.thread, g = gitOf(t), who = S.folder === "sent" || S.folder === "drafts" ? { ...(m.to[0] || m.from) } : (t.participants.find((p) => !M.accounts.some((a) => a.email === p.email)) || m.from);
    return `<div class="mcard ${S.density} ${t.unread ? "un" : ""} ${on ? "sel" : ""}" ${curAttr(on)} data-act="thread" data-arg="${t.thread}" data-ctx="thread|${t.thread}" ${V.accBar || S.acc === "*" ? `style="--c:${M.acc(m.account).color}"` : ""}>
      ${V.accBar || S.acc === "*" ? '<span class="abar"></span>' : ""}${avatar({ ...who, name: who.name || who.email }, "s32")}
      <div class="mc-b"><div class="row"><span class="who trunc grow">${esc(S.folder === "sent" || S.folder === "drafts" ? who.name || who.email || "Без получателя" : people3(t))}</span>${t.count > 1 ? `<span class="cn">${t.count}</span>` : ""}<span class="dt mono">${fmtDate(m.date)}</span></div>
      <div class="sj trunc">${esc(m.subject)}</div><div class="sn trunc">${esc(m.snippet)}</div>
      ${g || m.labels.length || hasAtt(t) || t.starred ? `<div class="row tags">${g ? gitChip(g) : ""}${labelsHtml(m)}<span class="grow"></span>${hasAtt(t) ? icon("clip", "s12 muted") : ""}${t.starred ? icon("star", "s12 fill am") : ""}</div>` : ""}</div>
      <div class="quick">${starBtn(t.thread, t.starred)}<button class="btn g ib sm" data-act="markUnread" data-arg="${t.thread}" title="Прочитано / не прочитано (U)" aria-label="Прочитано или не прочитано">${icon("mail")}</button><button class="btn g ib sm" data-act="archive" data-arg="${t.thread}" title="В архив (E)" aria-label="В архив">${icon("archive")}</button><button class="btn g ib sm" data-act="trash" data-arg="${t.thread}" title="Удалить (Del)" aria-label="Удалить">${icon("trash")}</button></div></div>`;
  }
  function emptyList() {
    const filtered = S.q || Object.values(S.f).some(Boolean) || S.smart.size || S.labels.size;
    if (S.sync[cur().id] != null) return `<div class="empty"><span class="spin"></span><b>Загружаем письма</b><span>Первая загрузка идёт частями, новые письма появятся сверху.</span></div>`;
    return filtered ? `<div class="empty">${icon("search", "s20")}<b>Ничего не нашлось</b><span>Измените запрос или снимите фильтры.</span><button class="btn" data-act="clearFilters">Снять фильтры</button></div>`
      : `<div class="empty">${icon(ROLE[S.folder]?.[1] || "folder", "s20")}<b>В папке «${esc(folderName(cur(), S.folder))}» пусто</b><span>${S.folder === "drafts" ? "Недописанные письма сохраняются здесь." : S.folder === "trash" ? "Удалённые письма хранятся 30 дней." : "Письма появятся после получения почты."}</span></div>`;
  }
  function listHtml(rowFn, groups) {
    let g = ""; const l = threadList();
    return l.length ? l.map((t) => { const d = dateGroup(t.last.date); const s = groups && d !== g ? `<div class="dgrp">${d}</div>` : ""; g = d; return s + rowFn(t); }).join("") : emptyList();
  }
  const searchBox = (ph = "Поиск писем") => `<label class="sbox">${icon("search")}<input class="inp" data-k="q" data-in="q" value="${esc(S.q)}" placeholder="${ph}" title="Можно: from:марина has:attachment is:unread repo:gitstream" aria-label="${ph}">${S.q ? `<button class="btn g ib sm" data-act="clearQ" aria-label="Очистить поиск">${icon("x", "s12")}</button>` : '<span class="kbd">/</span>'}</label>`;
  ACT.clearQ = () => { S.q = ""; };
  const filterBtns = (short) => [["unread", "Новые", "mail"], ["starred", "Помеченные", "star"], ["att", "Вложения", "clip"], ["git", "Git", "branch"]].map(([k, l, i]) => `<button class="tg ${S.f[k] ? "on" : ""}" aria-pressed="${S.f[k]}" data-act="filter" data-arg="${k}" title="${l}">${icon(i, "s12")}${short ? "" : l}</button>`).join("");

  const isOpen = (m, ms) => !S.collapsed.has(m.id) && (S.expanded.has(m.id) || m === ms.filter((x) => !x.draft).pop() || m.id === S.msg);
  function bodyHtml(m) {
    if (S.view === "source") return `<pre class="src">${esc(`Message-ID: <${m.id}.${m.thread}@gitstream.example>\nFrom: ${m.from.name} <${m.from.email}>\nTo: ${m.to.map((p) => p.email).join(", ")}\nDate: ${fmtFull(m.date)}\nSubject: ${m.subject}\nContent-Type: text/html; charset=utf-8\n\n${m.body.replace(/></g, ">\n<")}`)}</pre>`;
    const open = S.quote.has(m.id);
    return m.body.replace(/<blockquote>[\s\S]*?<\/blockquote>/g, (q) => `<button class="qbtn" data-act="quote" data-arg="${m.id}" aria-expanded="${open}">${open ? "Скрыть цитату" : "Показать цитату"}</button>${open ? q : ""}`);
  }
  const attsHtml = (m) => (m.attachments?.length ? `<div class="atts">${m.attachments.map((a, i) => attChip(a, `data-act="attach" data-arg="${m.id}|${i}"`)).join("")}${m.attachments.some((a) => a.type === "patch") ? `<button class="btn" data-act="patch" data-arg="${m.id}">${icon("patch")} Применить патч</button>` : ""}</div>` : "");
  function gitStrip(m) {
    const g = m.git, r = M.repos[g.repo];
    return `<div class="gstrip">${icon("repo")}<b>${esc(r.name)}</b>${g.pr ? `<span class="chip stc">PR #${g.pr}</span>` : ""}${g.issue ? `<span class="chip stc">Issue #${g.issue}</span>` : ""}${g.tag ? `<span class="chip tag">${esc(g.tag)}</span>` : ""}${g.branch ? `<span class="chip loc">${esc(g.branch)}</span>` : ""}${g.sha ? `<span class="mono sec gsha">${g.sha}</span>` : ""}${g.path ? `<span class="mono sec trunc">${esc(g.path)}</span>` : ""}<span class="grow"></span><button class="btn sm" data-act="openGit" data-arg="${m.id}" title="Открыть в репозитории (G)">${icon("branch")} Открыть в репозитории</button></div>`;
  }
  const threadGit = () => { const ms = threadMsgs().filter((m) => m.git); return ms.find((m) => m.id === S.msg) || ms.find((m) => m.git.pr || m.git.issue) || ms[ms.length - 1]; };
  const mailBtn = (act, ic, label, key, arg = "", text) => `<button class="btn g ${text ? "" : "ib"}" data-act="${act}" data-arg="${arg}" title="${label}${key ? ` (${key})` : ""}" aria-label="${label}">${icon(ic)}${text ? " " + label : ""}</button>`;
  const threadActions = () => `${mailBtn("reply", "reply", "Ответить", "R", "", true)}${mailBtn("replyAll", "reply-all", "Ответить всем", "A")}${mailBtn("forward", "forward", "Переслать", "F")}<span class="sep"></span>${mailBtn("archive", "archive", "В архив", "E")}${mailBtn("trash", "trash", "Удалить", "Del")}${mailBtn("markUnread", "mail", "Прочитано / не прочитано", "U")}${mailBtn("moveMenu", "folder", "Переместить", "")}${mailBtn("labelMenu", "label", "Метки", "")}`;
  /** Тред карточками — варианты B, C и E */
  function readerCards() {
    if (!S.thread) return noThread();
    const ms = threadMsgs(), g = threadGit(), last = ms[ms.length - 1]; if (!last) return noThread();
    return `<div class="rd-h"><div class="row"><h1 class="grow">${esc(ms[0].subject)}</h1>${starBtn(S.thread, ms.some((m) => m.starred))}</div>
      <div class="row rd-act">${threadActions()}<span class="grow"></span>${labelsHtml(ms.filter((m) => !m.draft).pop() || last)}</div>${g ? gitStrip(g) : ""}</div>
      <div class="scroll rd-b" data-scroll="rd:${S.thread}">${ms.filter((m) => !m.draft).map((m) => msgCard(m, ms)).join("")}
      ${S.inline ? '<div class="reply-box" data-slot="inline"></div>' : `<button class="reply-ph" data-act="reply">${icon("reply")} Ответить ${esc(isMine(last) ? "" : last.from.name.split(" ")[0] === "GitHub" ? "в обсуждении" : ": " + last.from.name)}<span class="grow"></span><span class="kbd">R</span></button>`}</div>`.replace("Ответить : ", "Ответить: ");
  }
  function msgCard(m, ms) {
    const open = isOpen(m, ms);
    return `<article class="msg ${open ? "open" : ""}" data-ctx="msg|${m.id}"><header data-act="toggleMsg" data-arg="${m.id}" aria-expanded="${open}">${avatar(m.from, open ? "s32" : "s24")}
      <div class="grow"><div class="row"><b class="trunc">${esc(isMine(m) ? "Вы" : m.from.name)}</b>${open ? `<span class="muted trunc">${esc(m.from.email)}</span>` : `<span class="muted trunc grow">${esc(m.snippet)}</span>`}</div>
      ${open ? `<div class="muted trunc">Кому: ${esc(m.to.map((p) => (M.accounts.some((a) => a.email === p.email) ? "вам" : p.name || p.email)).join(", "))}${m.cc?.length ? `, копия: ${esc(m.cc.map((p) => p.name).join(", "))}` : ""}</div>` : ""}</div>
      <span class="mono muted">${open ? fmtFull(m.date) : fmtDate(m.date)}</span>${open ? `<button class="btn g ib sm" data-act="reply" data-arg="${m.id}" title="Ответить" aria-label="Ответить">${icon("reply")}</button><button class="btn g ib sm" data-act="moreMsg" data-arg="${m.id}" title="Ещё" aria-label="Ещё действия">${icon("more")}</button>` : ""}</header>
      ${open ? `<div class="mail-body">${bodyHtml(m)}</div>${attsHtml(m)}` : ""}</article>`;
  }
  const noThread = () => `<div class="empty">${icon("mail-open", "s20")}<b>Выберите письмо</b><span><span class="kbd">J</span> и <span class="kbd">K</span> листают список, <span class="kbd">C</span> открывает новое письмо.</span></div>`;

  // ---------- дерево
  function treeHtml(opt = {}) {
    const kind = V.treeKind ? V.treeKind() : "all", ok = (n) => kind === "all" || n.type === kind;
    const ghost = S.wiz && V.ghost ? `<div class="tr ghost" style="padding-left:8px">${icon("mail")}<span class="trunc grow">${esc(S.wiz.name || S.wiz.email || "Новая учётка")}</span><span class="spin"></span></div>` : "";
    const node = (n, d) => {
      const pad = `style="padding-left:${8 + d * 16}px"`;
      if (n.type === "group") { const ch = n.children.filter(ok); if (!ch.length && kind !== "all") return ""; const u = ch.filter((c) => c.type === "mail").reduce((s, c) => s + unread(c.id), 0);
        return `<div class="tr grp" ${pad} data-act="group" data-arg="${n.id}" data-ctx="tree|" data-drop="${n.id}">${icon(n.open ? "chev-d" : "chev-r", "s12")}${icon("folder")}<span class="trunc grow">${esc(n.name)}</span>${!n.open && u ? `<span class="cn ac">${u}</span>` : `<span class="cn">${ch.length}</span>`}</div>${n.open ? ch.map((c) => node(c, d + 1)).join("") : ""}`; }
      if (!ok(n)) return "";
      if (n.type === "repo") { const r = M.repos[n.id], on = S.mode === "repo" && S.repo === n.id;
        return `<div class="tr ${on ? "sel" : ""}" ${pad} data-act="repo" data-arg="${n.id}" data-ctx="repo|${n.id}" draggable="true" data-node="${n.id}"><span class="tw"></span>${icon("repo")}<span class="trunc">${esc(r.name)}</span><span class="mono muted trunc grow">${esc(r.branch)}</span>${r.behind ? `<span class="ab dn">↓${r.behind}</span>` : ""}${r.changes ? `<span class="chg" title="Изменённых файлов: ${r.changes}"><span class="dot"></span>${r.changes}</span>` : ""}</div>`; }
      const a = M.acc(n.id); if (!a) return ""; const open = S.openAcc.has(a.id), u = unread(a.id), on = S.mode === "mail" && (S.acc === a.id || (S.acc === "*" && !!S.accs?.has(a.id)));
      return `<div class="tr ${on && (!open || S.label) ? "sel" : ""} ${a.fresh ? "fresh" : ""}" ${pad} data-act="acc" data-arg="${a.id}" data-ctx="acc|${a.id}" draggable="true" data-node="${a.id}" title="${esc(a.email)}"><button class="tw" data-act="accToggle" data-arg="${a.id}" aria-label="Папки учётки" aria-expanded="${open}">${icon(open ? "chev-d" : "chev-r", "s12")}</button><span style="color:${a.color};display:flex">${icon("mail")}</span><span class="trunc grow">${esc(a.name)}</span>${a.status === "warn" ? `<button class="wrn" data-act="accSettings" data-arg="${a.id}" title="${esc(a.statusText)}" aria-label="${esc(a.statusText)}">${icon("alert")}</button>` : ""}${S.sync[a.id] != null ? '<span class="spin" title="Получаем почту"></span>' : u ? `<span class="cn ac">${u}</span>` : ""}</div>
        ${open ? a.folders.map((f) => `<div class="tr sub ${on && S.folder === f.id && !S.label ? "sel" : ""}" style="padding-left:${30 + d * 16}px" data-act="folder" data-arg="${a.id}|${f.id}">${icon(f.icon)}<span class="trunc grow">${esc(f.name)}</span>${folderCount(a.id, f.id)}</div>`).join("") : ""}`;
    };
    const allRow = opt.all && kind !== "repo" ? `<div class="tr ${S.mode === "mail" && S.acc === "*" && !S.accs ? "sel" : ""}" style="padding-left:8px" data-act="acc" data-arg="*"><span class="tw"></span>${icon("layers")}<span class="grow">Все входящие</span>${unread("*") ? `<span class="cn ac">${unread("*")}</span>` : ""}</div>` : "";
    return `<div class="scroll tree" data-scroll="tree" data-ctx="tree|" data-drop="">${allRow}${M.tree.map((n) => node(n, 0)).join("")}${ghost}</div>`;
  }
  const folderCount = (a, f) => { const n = f === "drafts" ? M.folderMessages(a, f).length : ["sent", "archive", "trash", "starred"].includes(f) ? 0 : unread(a, f); return n ? `<span class="cn ${f === "inbox" ? "ac" : ""}">${n}</span>` : ""; };
  const treeHead = (title = "Источники") => `<div class="ph"><span class="pt grow">${title}</span><button class="btn g ib sm" data-act="addMenu" title="Добавить репозиторий или почту" aria-label="Добавить репозиторий или почту">${icon("plus")}</button></div>`;

  /** Папки и метки учётки в стиле панели веток */
  function foldersHtml(opt = {}) {
    const a = cur(), fs = a.id === "*" ? Object.entries(ROLE).map(([id, [name, ic]]) => ({ id, name, icon: ic })) : a.folders;
    const ls = a.id === "*" ? M.accounts.flatMap((x) => x.labels) : a.labels;
    return `<div class="sh">${opt.plain ? "" : icon("chev-d", "s12")}Папки <span class="cn">${fs.length}</span></div>
      ${fs.map((f) => `<div class="tr ${S.folder === f.id && !S.label ? "sel" : ""}" style="padding-left:${opt.plain ? 10 : 24}px" data-act="folder" data-arg="${a.id}|${f.id}">${icon(f.icon)}<span class="trunc grow">${esc(f.name)}</span>${folderCount(a.id, f.id)}</div>`).join("")}
      <div class="sh" style="margin-top:6px">${opt.plain ? "" : icon("chev-d", "s12")}Метки <span class="cn">${ls.length}</span></div>
      ${ls.map((l) => `<div class="tr ${S.label === l.id ? "sel" : ""}" style="padding-left:${opt.plain ? 10 : 24}px" data-act="label" data-arg="${a.id}|${l.id}"><span class="ldot" style="--c:${l.color}"></span><span class="trunc grow">${esc(l.name)}</span><span class="cn">${M.messages.filter((m) => (a.id === "*" || m.account === a.id) && m.labels.includes(l.id)).length}</span></div>`).join("") || '<div class="muted" style="padding:2px 24px">Меток пока нет</div>'}`;
  }

  // ---------- граф: одна раскладка линий и для коммитов, и для писем
  const RH = 26, LW = 14;
  function lanes(rows) { // rows: [{id, parents}], новые сверху; родители ниже детей
    const idx = new Map(rows.map((r, i) => [r.id, i])), act = [], out = [], edges = [];
    const free = () => { const i = act.indexOf(null); return i >= 0 ? i : act.push(null) - 1; };
    rows.forEach((r, i) => {
      let l = act.indexOf(r.id); if (l < 0) l = free();
      act.forEach((v, k) => { if (v === r.id) act[k] = null; });
      out[i] = l; act[l] = null;
      (r.parents || []).filter((p) => idx.has(p)).forEach((p, n) => {
        let v = n === 0 ? l : act.indexOf(p); if (v < 0) v = free();
        act[v] = p; edges.push({ c: i, p: idx.get(p), v });
      });
    });
    return { lane: out, edges, width: Math.max(1, ...out.map((x) => x + 1), ...edges.map((e) => e.v + 1)) };
  }
  function graphSvg(rows, nodeCls, dim) {
    const g = lanes(rows), x = (l) => 12 + l * LW, y = (i) => i * RH + RH / 2, col = (l) => `var(--l${(l % 6) + 1})`;
    const path = (e) => { const a = g.lane[e.c], b = g.lane[e.p], y1 = y(e.c), y2 = y(e.p); let d = `M${x(a)} ${y1}`, yy = y1;
      if (e.v !== a) { yy = y1 + RH; d += `C${x(a)} ${y1 + RH / 2} ${x(e.v)} ${y1 + RH / 2} ${x(e.v)} ${yy}`; }
      if (e.v !== b) { if (y2 - RH > yy) d += `V${y2 - RH}`; const s = Math.max(yy, y2 - RH); d += `C${x(e.v)} ${s + RH / 2} ${x(b)} ${s + RH / 2} ${x(b)} ${y2}`; } else d += `V${y2}`;
      return d; };
    const w = 12 + g.width * LW + 2;
    return { w, svg: `<svg class="gsvg" width="${w}" height="${rows.length * RH}" aria-hidden="true">${g.edges.map((e) => `<path d="${path(e)}" stroke="${col(e.v)}" class="${dim && dim(rows[e.c]) ? "dim" : ""}"/>`).join("")}${rows.map((r, i) => `<circle cx="${x(g.lane[i])}" cy="${y(i)}" r="4" style="--n:${col(g.lane[i])}" class="${nodeCls(r)} ${dim && dim(r) ? "dim" : ""}"/>`).join("")}</svg>` };
  }

  // ---------- вид репозитория
  const refChip = (r) => `<span class="chip ${r.t}">${r.t === "head" ? icon("check", "s12") : ""}${esc(r.n)}</span>`;
  const mailFor = (c) => M.messages.filter((m) => m.git && m.git.repo === S.repo && (m.git.sha === c.sha || (!m.git.sha && c.refs.some((r) => r.n === m.git.branch || r.n.replace(/^(origin|kenjiw)\//, "") === m.git.branch))));
  const curCommit = () => M.commitsBy[S.repo].find((c) => c.sha === S.commit) || M.commitsBy[S.repo][0];
  R.repoTool = () => { const r = M.repos[S.repo];
    return `<div class="rbox"><span class="logo">${icon("branch")}</span><span class="col"><b class="trunc">${esc(r.name)}</b><span class="mono trunc">${esc(r.branch)}</span></span></div>
    <button class="tb" data-act="menuRepo" data-arg="repo">Репозиторий ${icon("chev-d", "s12")}</button><button class="tb" data-act="menuRepo" data-arg="local">Локально ${icon("chev-d", "s12")}</button><button class="tb" data-act="menuRepo" data-arg="branch">Ветка ${icon("chev-d", "s12")}</button><span class="sep"></span>
    <button class="btn tbh" data-act="fetchRepo" data-arg="Fetch">${icon("fetch")} Fetch</button><button class="btn tbh" data-act="gitStub" data-arg="Pull">${icon("pull")} Pull${r.behind ? ` <span class="ab dn">↓${r.behind}</span>` : ""}</button><button class="btn tbh" data-act="gitStub" data-arg="Push">${icon("push")} Push${r.ahead ? ` <span class="ab up">↑${r.ahead}</span>` : ""}</button>
    <button class="btn p tbh" data-act="gitStub" data-arg="Коммит">${icon("commit")} Коммит${r.changes ? ` <span class="cn on">${r.changes}</span>` : ""}</button>`; };
  R.branches = () => { const cs = M.commitsBy[S.repo], by = (t) => cs.flatMap((c) => c.refs.filter((r) => t.includes(r.t))), q = S.bq.toLowerCase();
    const sec = (title, list, ic, cls) => { const l = list.filter((r) => r.n.toLowerCase().includes(q)); return `<div class="sh">${icon("chev-d", "s12")}${title} <span class="cn">${l.length}</span></div>${l.map((r) => { const m = S.hlBranch && (r.n === S.hlBranch || r.n.replace(/^(origin|kenjiw)\//, "") === S.hlBranch); return `<div class="tr ${m ? "sel" : ""} ${r.t === "head" ? "hd" : ""}" style="padding-left:24px" data-act="branch" data-arg="${esc(r.n)}"><span class="${cls}">${icon(ic)}</span><span class="trunc grow">${esc(r.n)}</span></div>`; }).join("")}`; };
    return `<div class="ph"><span class="pt">Ветки</span><label class="sbox grow">${icon("search")}<input class="inp" data-k="bq" data-in="bq" value="${esc(S.bq)}" placeholder="Фильтр" aria-label="Фильтр веток"></label></div><div class="scroll" data-scroll="br">${sec("Локальные", by(["head", "loc"]), "branch", "cl")}${sec("Удалённые", by(["rem"]), "branch", "cr")}${sec("Теги", by(["tag"]), "tag", "ct")}</div>`; };
  R.graph = () => { const cs = M.commitsBy[S.repo], g = graphSvg(cs.map((c) => ({ id: c.sha, parents: c.parents, c })), (r) => (r.c.unpushed ? "fill" : "")), b = S.back && msg(S.back);
    return `<div class="ph"><span class="pt">Журнал</span><span class="sec">Все ветки</span><span class="grow"></span><label class="sbox" style="width:240px">${icon("search")}<input class="inp" placeholder="Сообщение, автор, SHA" aria-label="Поиск коммитов"></label></div>
      ${b ? `<div class="backbar">${icon("mail")}<span class="trunc grow">Открыто из письма: ${esc(b.from.name)}, ${esc(b.subject)}</span><button class="btn sm" data-act="backMail">${icon("undo")} Вернуться к письму</button><button class="btn g ib sm" data-act="dropBack" aria-label="Скрыть">${icon("x", "s12")}</button></div>` : ""}
      <div class="gh" style="--g:${Math.max(g.w, 52)}px"><span class="gc">Граф</span><span class="grow">Сообщение</span><span class="ca">Автор</span><span class="cd">Дата</span><span class="cs">SHA</span></div>
      <div class="scroll" data-scroll="graph:${S.repo}"><div class="gwrap" style="--g:${Math.max(g.w, 52)}px">${g.svg}${cs.map((c) => { const on = c.sha === S.commit, ml = mailFor(c); return `<div class="crow ${on ? "sel" : ""}" ${curAttr(on)} data-act="commit" data-arg="${c.sha}"><span class="gc"></span>${c.refs.map(refChip).join("")}<span class="trunc grow">${esc(c.msg)}</span>${ml.length ? `<button class="mlk" data-act="openMail" data-arg="${ml[0].id}" title="Письма об этом коммите: ${ml.length}" aria-label="Письма об этом коммите: ${ml.length}">${icon("mail", "s12")}${ml.length}</button>` : ""}<span class="ca trunc">${esc(c.author)}</span><span class="cd mono">${fmtDate(c.date)}</span><span class="cs mono">${c.sha}</span></div>`; }).join("")}</div></div>`; };
  R.details = () => { const c = curCommit(), ml = mailFor(c), kv = (k, v) => `<span class="muted">${k}</span><div class="wrap">${v}</div>`;
    return `<div class="ph"><span class="pt">Коммит</span><span class="mono">${c.sha}</span></div><div class="scroll det" data-scroll="det"><h2>${esc(c.msg)}</h2><div class="kv">${kv("Автор", esc(c.author))}${kv("Дата", `<span class="mono">${fmtFull(c.date)}</span>`)}${c.parents.length ? kv("Родители", c.parents.map((p) => `<button class="lnk mono" data-act="commit" data-arg="${p}">${p}</button>`).join(" ")) : ""}${c.refs.length ? kv("Ссылки", c.refs.map(refChip).join(" ")) : ""}</div>
      ${ml.length ? `<div class="sh" style="padding:0;margin-top:12px">Переписка <span class="cn">${ml.length}</span></div>${ml.map((m) => `<button class="mlrow" data-act="openMail" data-arg="${m.id}">${avatar(m.from, "s20")}<span class="trunc grow">${esc(m.subject)}</span><span class="mono muted">${fmtDate(m.date)}</span></button>`).join("")}` : ""}</div>`; };
  const POOL = { gitstream: M.files, "northwind-api": [{ st: "M", path: "src/middleware/rate_limit.rs" }, { st: "A", path: "src/redis/token_bucket.lua" }, { st: "M", path: "config/default.toml" }, { st: "M", path: "tests/orders.rs" }], "northwind-web": [{ st: "M", path: "src/cart/Checkout.vue" }, { st: "M", path: "tests/checkout.spec.ts" }, { st: "A", path: "src/cart/useCart.ts" }], "tauri-plugin-askpass": [{ st: "M", path: "src/bridge.rs" }, { st: "M", path: "README.md" }], dotfiles: [{ st: "M", path: ".zshrc" }, { st: "M", path: ".gitconfig" }] };
  const filesOf = () => { const l = POOL[S.repo], n = 1 + (parseInt(S.commit.slice(0, 2), 16) % l.length); return l.slice(0, Math.max(2, n)); };
  const split = (p) => { const i = p.lastIndexOf("/"); return [p.slice(i + 1), p.slice(0, i + 1)]; };
  R.files = () => `<div class="ph"><span class="pt grow">Файлы</span><span class="cn">${filesOf().length}</span></div><div class="scroll" data-scroll="files">${filesOf().map((f, i) => `<div class="tr ${i === S.file ? "sel" : ""}" style="padding-left:10px" data-act="file" data-arg="${i}"><span class="bdg b${f.st}">${f.st}</span><span>${split(f.path)[0]}</span><span class="mono muted trunc">${split(f.path)[1]}</span></div>`).join("")}</div>`;
  const DIFFS = {
    rs: [[" ", 'let cfg = Config::load()?;'], ["-", "let ttl = Duration::from_secs(60);"], ["+", "let ttl = Duration::from_secs(cfg.window_secs);"], [" ", "let key = format!(\"rl:{}\", client_id);"], ["+", "let left = bucket.take(&key, ttl).await?;"], [" ", "if left == 0 {"], [" ", "    return Err(ApiError::TooManyRequests);"], [" ", "}"]],
    vue: [[" ", "<template>"], [" ", '  <div class="tree">'], ["-", '    <RepoNode v-for="n in nodes" :key="n.id" :node="n" />'], ["+", '    <component :is="nodeView(n)" v-for="n in nodes" :key="n.id" :node="n" />'], [" ", "  </div>"], [" ", "</template>"]],
    ts: [[" ", 'import { ref } from "vue";'], ["+", 'import { invoke } from "@tauri-apps/api/core";'], [" ", ""], ["-", "const items = ref([]);"], ["+", "const items = ref<MailThread[]>([]);"], [" ", "export function useItems() {"], [" ", "  return { items };"], [" ", "}"]],
  };
  R.diff = () => { const f = filesOf()[S.file] || filesOf()[0], e = f.path.split(".").pop(), d = DIFFS[e] || DIFFS.ts; let a = 41, b = 41;
    return `<div class="ph"><button class="tab on">Изменения</button><span class="mono trunc"><span class="muted">${esc(split(f.path)[1])}</span>${esc(split(f.path)[0])}</span><span class="grow"></span><span class="seg"><button class="on">Unified</button><button data-act="gitStub" data-arg="Side-by-side">Side-by-side</button></span></div><div class="scroll dif mono" data-scroll="diff"><div class="hunk">@@ -42,${d.filter((x) => x[0] !== "+").length} +42,${d.filter((x) => x[0] !== "-").length} @@</div>${d.map(([k, t]) => `<div class="dl ${k === "+" ? "ad" : k === "-" ? "rm" : ""}"><span>${k === "+" ? "" : ++a}</span><span>${k === "-" ? "" : ++b}</span><i>${k}</i><code>${esc(t)}</code></div>`).join("")}</div>`; };

  // ---------- тулбар и строка состояния почты
  R.mailTool = () => { const a = cur(), busy = a.id === "*" ? Object.keys(S.sync).length : S.sync[a.id] != null;
    return `<div class="rbox"><span class="logo" style="background:${a.color}">${icon(a.id === "*" ? "layers" : "mail")}</span><span class="col"><b class="trunc">${esc(a.name)}</b><span class="mono trunc">${esc(a.email || plural(M.accounts.length, "учётка", "учётки", "учёток"))}</span></span></div>
    <button class="btn tbh" data-act="sync" ${busy ? "disabled" : ""} title="Получить почту">${busy ? '<span class="spin"></span>' : icon("fetch")} Получить</button><button class="btn p tbh" data-act="compose" title="Написать письмо (${V.composeKey || "C"})">${icon("pen")} Написать</button>`; };
  R.toolEnd = () => `<button class="btn g ib" data-act="keys" title="Горячие клавиши" aria-label="Горячие клавиши">${icon("keyboard")}</button>`;
  R.status = () => {
    if (S.mode === "repo") { const r = M.repos[S.repo]; return `<span class="it">${icon("branch", "s12")}${esc(r.branch)}</span><span class="it">↑${r.ahead} ↓${r.behind}</span><span class="it">${r.changes ? "Изменённых файлов: " + r.changes : "Рабочая копия чистая"}</span><span class="grow"></span><span class="mono trunc">${esc(r.path)}</span>`; }
    const a = cur(), busy = Object.keys(S.sync);
    return `<span class="it"><span class="dot" style="background:${a.color}"></span>${esc(a.email || a.name)}</span>${busy.length ? busy.map((id) => `<span class="it"><span class="bar" style="width:90px"><i style="width:${S.sync[id]}%"></i></span>${esc(M.acc(id)?.name || "")}: получаем письма, ${Math.round(S.sync[id])}%</span>`).join("") : `<span class="it">${icon("check", "s12")}Обновлено ${fmtTime(a.syncedAt || GS.NOW)}</span>`}<span class="it">Непрочитанных: ${unread(a.id)}</span>${a.status === "warn" ? `<button class="it wrn" data-act="accSettings" data-arg="${a.id}">${icon("alert", "s12")}${esc(a.statusText)}</button>` : ""}<span class="grow"></span>${a.quota ? `<span class="it">Занято ${String(a.quota.used).replace(".", ",")} из ${a.quota.total} ГБ</span>` : ""}`; };

  // ============================================================ мастер добавления почты
  const DOMAINS = { gmail: ["gmail.com"], outlook: ["outlook.com", "hotmail.com", "live.com"], icloud: ["icloud.com", "me.com"], yandex: ["yandex.ru", "ya.ru"], fastmail: ["fastmail.com"] };
  const detect = (email) => { const d = (email.split("@")[1] || "").toLowerCase(); if (!/\.[a-z]{2,}$/.test(d)) return null; return Object.keys(DOMAINS).find((k) => DOMAINS[k].includes(d)) || "imap"; };
  const wprov = () => M.providers.find((p) => p.id === S.wiz.prov);
  const STEPS = [["provider", "Провайдер"], ["creds", "Вход"], ["check", "Проверка"], ["settings", "Настройки"]];
  const steps = () => (V.wizard === "console" ? STEPS.slice(1) : STEPS);
  function openWizard(step) {
    if (S.wiz) return;
    S.wiz = { step: V.wizard === "console" ? "creds" : "provider", prov: V.wizard === "console" ? null : "gmail", email: "", pass: "", oauth: "idle", adv: false, imap: { host: "", port: 993, sec: "SSL/TLS" }, smtp: { host: "", port: 587, sec: "STARTTLS" }, checks: [], out: [], err: {}, name: "", color: "var(--l5)", group: "", period: "90", notif: true, run: 0 };
    if (step) presetWizard(step);
    setTimeout(() => $("#wiz input, #wiz .pv.on")?.focus(), 50);
  }
  function setProv(id) { const w = S.wiz, p = M.providers.find((x) => x.id === id); w.prov = id; w.oauth = "idle"; w.err = {}; w.imap = { ...p.imap }; w.smtp = { ...p.smtp }; w.adv = id === "imap"; if (id === "imap") guess(); }
  function guess() { const w = S.wiz, d = w.email.split("@")[1]; if (w.prov === "imap" && d && !w.touched) { w.imap.host = "imap." + d; w.smtp.host = "smtp." + d; } }
  const sample = (id) => M.at("demo", "x").replace("x.example", (DOMAINS[id] || ["studio-morozov.example"])[0]);
  const W = {
    prov: (id) => { setProv(id); }, step: (s) => { S.wiz.run++; S.wiz.step = s; S.wiz.err = {}; if (S.wiz.oauth !== "idle") S.wiz.oauth = "idle"; },
    adv: () => { S.wiz.adv = !S.wiz.adv; }, close: () => closeWizard(),
    fill: () => { const w = S.wiz; if (!w.prov) setProv("fastmail"); w.email = sample(w.prov); w.pass = "abcd-efgh-ijkl"; w.err = {}; guess(); },
    bad: () => { const w = S.wiz; if (!w.prov) setProv("fastmail"); w.email = w.email || sample(w.prov); w.pass = "wrong"; guess(); W.next(); },
    color: (c) => { S.wiz.color = c; }, period: (p) => { S.wiz.period = p; }, cancelOauth: () => { S.wiz.run++; S.wiz.oauth = "idle"; },
    next: () => {
      const w = S.wiz, p = wprov();
      if (w.step === "provider") { w.step = "creds"; setTimeout(() => $("#wiz input")?.focus(), 30); return; }
      if (w.step === "creds") {
        w.err = {};
        if (!valid({ email: w.email })) w.err.email = w.email ? "Проверьте адрес: нужен вид имя@домен" : "Введите адрес почты";
        if (p && p.auth !== "oauth" && !w.pass) w.err.pass = "Введите пароль";
        if (p && p.id === "imap" && !w.imap.host) w.err.host = "Укажите сервер IMAP";
        if (Object.keys(w.err).length || !p) return;
        if (p.auth === "oauth" && w.oauth !== "ok") { w.oauth = "wait"; const run = ++w.run; setTimeout(() => { if (S.wiz === w && w.run === run) { w.oauth = "ok"; startCheck(); render(); } }, 2400); return; }
        startCheck(); return;
      }
      if (w.step === "check") { if (w.checks.every((c) => c === "ok")) toSettings(); return; }
      if (w.step === "settings") { if (!w.name.trim()) { w.err = { name: "Введите название" }; return; } finish(); }
    },
    retry: () => { startCheck(); },
  };
  function toSettings() { const w = S.wiz; w.step = "settings"; if (!w.name) w.name = wprov().id === "imap" ? w.email.split("@")[1].split(".")[0].replace(/^./, (c) => c.toUpperCase()) : wprov().short; }
  const checkList = () => { const w = S.wiz, s = `${w.imap.host}:${w.imap.port}`; return [["Подключение к серверу", s], ["Вход", w.email], ["Список папок", "7 папок, 1 248 писем"], ["Отправка писем", `${w.smtp.host}:${w.smtp.port}`]]; };
  const wire2 = () => { const w = S.wiz; return [
    [`* OK [CAPABILITY IMAP4rev1 IDLE] ${w.imap.host} ready`, "TLS 1.3, сертификат действителен"],
    [wprov().auth === "oauth" ? "A2 AUTHENTICATE XOAUTH2 ••••" : `A2 LOGIN ${w.email} ••••`, "A2 OK вход выполнен"],
    ['A3 LIST "" "*"', '* LIST INBOX, Sent, Drafts, Archive, Spam, Trash, Work', "A3 OK 7 папок, 1 248 писем"],
    [`220 ${w.smtp.host} ESMTP`, "250 AUTH OK, отправка доступна"]]; };
  function startCheck(instant) {
    const w = S.wiz, run = ++w.run; w.step = "check"; w.checks = ["run", "", "", ""]; w.out = []; w.fail = false;
    const out = (t, k = "") => w.out.push({ t: `14:30:${String(2 + w.out.length).padStart(2, "0")}`, text: t, k });
    const one = (i) => {
      if (i === 1 && w.pass === "wrong") { w.checks[1] = "er"; w.fail = true; out(wire2()[1][0]); out("A2 NO [AUTHENTICATIONFAILED] Invalid credentials", "er"); return false; }
      wire2()[i].forEach((t) => out(t, / OK/.test(t) ? "ok" : "")); w.checks[i] = "ok"; if (i < 3) w.checks[i + 1] = "run"; return i < 3;
    };
    if (instant != null) { for (let i = 0; i < instant && one(i); i++); return; }
    const tick = (i) => setTimeout(() => { if (S.wiz !== w || w.run !== run) return; const more = one(i); render(); if (more) tick(i + 1); else if (!w.fail) $("#wiz [data-primary]")?.focus(); }, 750);
    tick(0);
  }
  function closeWizard() { if (S.wiz) S.wiz.run++; S.wiz = null; }
  function presetWizard(step) {
    const w = S.wiz;
    if (step === "creds" && V.wizard === "console") { w.email = sample("yandex"); setProv("yandex"); return; }
    if (step === "creds") { w.step = "creds"; setProv("yandex"); w.email = sample("yandex"); return; }
    if (step === "imap") { w.step = "creds"; w.email = sample("imap"); setProv("imap"); return; }
    if (step === "oauth") { setProv("gmail"); w.step = "creds"; w.email = sample("gmail"); w.oauth = "wait"; return; }
    setProv("fastmail"); w.email = sample("fastmail"); w.pass = step === "error" ? "wrong" : "abcd-efgh";
    startCheck(step === "check" ? 2 : 4);
    if (step === "settings") toSettings();
  }
  const NEWMAIL = (a, me) => { const P2 = M.people, D = (d, hh, mm) => new Date(2026, 11, d, hh, mm).toISOString(); return [
    [P2.friend, D(22, 13, 10), "Фото с озера", "Залил все фото в общую папку, ссылка внутри. Лучшие отметил.", "<p>Залил все фото в <a href=\"#\">общую папку</a>. Лучшие отметил.</p><p>Сергей</p>", true],
    [P2.sarah, D(22, 10, 22), "Patches by email: a small spec", "I wrote down how applying patches from mail could work, two pages.", "<p>I wrote down how applying patches from mail could work, two pages. Tell me what is missing.</p><p>Sarah</p>", true, { repo: "gitstream", branch: "main" }],
    [P2.bank, D(21, 9, 0), "Квитанция об оплате хостинга", "Платёж 1 490 ₽ прошёл, квитанция во вложении.", "<p>Платёж 1 490 ₽ прошёл, квитанция во вложении.</p>", false, null, [{ name: "kvitanciya.pdf", size: "72 КБ", type: "pdf" }]],
    [P2.gh, D(20, 19, 45), "[gitstream/gitstream] Release v2.1.3", "v2.1.3 published. fix: keep Worktrees rows to a single line", "<p>Release <b>v2.1.3</b> published.</p>", false, { repo: "gitstream", tag: "v2.1.3", sha: "7a8a695" }],
    [P2.tauri, D(18, 12, 0), "Tauri Weekly #212", "Tauri 2.4, mobile plugins, IPC benchmarks", "<p>Tauri 2.4, mobile plugins, IPC benchmarks.</p>", false],
    [P2.kenji, D(16, 7, 30), "Translation glossary", "Shared the glossary, please check the git terms.", "<p>Shared the glossary, please check the git terms.</p><p>Kenji</p>", false],
  ].map(([from, date, subject, snippet, body, un, git, attachments], i) => ({ id: `${a}-${i}`, account: a, folder: "inbox", thread: `t-${a}-${i}`, from, to: [me], date, subject, snippet, body, unread: un, labels: [], git: git || undefined, attachments: attachments || undefined })); };
  function finish() {
    const w = S.wiz, id = "acc" + ++seq, p = wprov();
    const a = { id, name: w.name.trim(), email: w.email, provider: p.id, server: { imap: { ...w.imap }, smtp: { ...w.smtp } }, color: w.color, period: w.period, notif: w.notif, status: "ok", syncedAt: GS.NOW.toISOString(), quota: { used: 2.3, total: 15 }, folders: [{ id: "inbox", name: "Входящие", icon: "inbox" }], labels: [], fresh: true };
    M.accounts.push(a);
    const node = { type: "mail", id }, g = M.tree.find((n) => n.id === w.group); if (g) { g.children.push(node); g.open = true; } else M.tree.push(node);
    closeWizard(); S.sync[id] = 3; S.openAcc.add(id); goMail(id); log(`Учётка добавлена: ${a.name}`, "ok");
    const rest = [["sent", "Отправленные", "send"], ["drafts", "Черновики", "draft"], ["archive", "Архив", "archive"], ["spam", "Спам", "spam"], ["trash", "Корзина", "trash"], ["lists", "Рассылки", "folder"]];
    const mail = NEWMAIL(id, { name: M.me.name, email: a.email });
    const tick = setInterval(() => {
      if (!M.acc(id)) { clearInterval(tick); return; }
      if (rest.length) { const [i, n, ic] = rest.shift(); a.folders.push({ id: i, name: n, icon: ic }); }
      else if (mail.length) { M.messages.push(mail.shift()); sortMsgs(); }
      S.sync[id] = Math.min(99, S.sync[id] + 8);
      if (!rest.length && !mail.length) { clearInterval(tick); delete S.sync[id]; a.fresh = false; log(`${a.name}: загружено 6 писем`, "ok"); toast("Почта подключена", `${a.name}: 7 папок, письма за ${PERIOD[a.period] === "Все письма" ? "всё время" : PERIOD[a.period]}`); }
      render();
    }, 380);
  }
  // --- содержимое шагов
  const glyph = (p, c = "") => `<span class="pg ${c}" style="background:${p.color}">${p.id === "icloud" ? icon("cloud") : p.id === "imap" ? icon("server") : esc(p.glyph)}</span>`;
  const authNote = { oauth: "Вход через браузер", "app-password": "Пароль приложения", password: "Логин и пароль" };
  const inp = (k, v, o = {}) => `<input class="inp ${o.err ? "err" : ""}" id="w-${k}" data-k="w-${k}" data-w="${k}" value="${esc(v)}" type="${o.type || "text"}" placeholder="${o.ph || ""}" autocomplete="off" spellcheck="false" ${o.err ? `aria-invalid="true"` : ""} ${o.dis ? "disabled" : ""}>`;
  const fld = (k, l, body, err, hint) => `<div class="field"><label for="w-${k}">${l}</label>${body}${err ? `<span class="ferr">${err}</span>` : hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
  const server = () => { const w = S.wiz, row = (k, t) => `<span>${t}</span>${inp(k + ".host", w[k].host, { ph: k + ".example.ru", err: k === "imap" && w.err.host })}${inp(k + ".port", w[k].port)}<select class="inp" data-w="${k}.sec" aria-label="Шифрование ${t}">${["SSL/TLS", "STARTTLS", "Нет"].map((x) => `<option ${x === w[k].sec ? "selected" : ""}>${x}</option>`).join("")}</select>`; return `<div class="srvf"><span></span><span>Сервер</span><span>Порт</span><span>Шифрование</span>${row("imap", "Приём")}${row("smtp", "Отправка")}</div>${w.err.host ? `<span class="ferr">${w.err.host}</span>` : ""}`; };
  const demo = () => `<div class="demo">Для макета: <button class="lnk" data-wz="fill">заполнить примером</button>${wprov() && wprov().auth === "oauth" ? "" : ' или <button class="lnk" data-wz="bad">показать ошибку пароля</button>'}</div>`;
  const WB = {
    provider: () => `<div class="pgrid">${M.providers.map((p) => `<button class="pv ${p.id === S.wiz.prov ? "on" : ""}" data-wz="prov" data-arg="${p.id}" aria-pressed="${p.id === S.wiz.prov}">${glyph(p)}<span class="col"><b>${esc(p.name)}</b><span class="muted">${authNote[p.auth]}</span></span></button>`).join("")}</div>`,
    creds: () => { const w = S.wiz, p = wprov(), wait = w.oauth === "wait";
      if (wait) return `<div class="wait"><span class="spin big"></span><b>Подтвердите вход в браузере</b><span class="sec">Мы открыли страницу ${p.id === "gmail" ? "Google" : "Microsoft"} для ${esc(w.email)}. Как только вы разрешите доступ, проверка начнётся сама.</span><button class="btn" data-wz="cancelOauth">Отменить вход</button></div>`;
      return `${V.wizard === "console" ? "" : `<div class="row provline">${glyph(p, "sm")}<b>${esc(p.name)}</b><button class="lnk" data-wz="step" data-arg="provider">Сменить</button></div>`}
        ${fld("email", "Адрес почты", inp("email", w.email, { err: w.err.email, ph: "имя@домен" }), w.err.email, V.wizard === "console" && !p ? "Провайдера определим по адресу" : "")}
        ${V.wizard === "console" ? `<div class="detect">${p ? `${glyph(p, "sm")}<b>${esc(p.name)}</b><span class="mono muted trunc">${esc(w.imap.host)}:${w.imap.port}</span>` : '<span class="muted">Провайдер пока не определён</span>'}<span class="grow"></span><button class="btn sm" data-wz="pick">Выбрать провайдера</button></div>` : ""}
        ${p && p.auth === "oauth" ? `<div class="sec">Пароль вводить не нужно: ${p.id === "gmail" ? "Google" : "Microsoft"} спросит разрешение в браузере и выдаст GitStream отдельный ключ.</div>` : p ? fld("pass", p.auth === "app-password" ? "Пароль приложения" : "Пароль", inp("pass", w.pass, { type: "password", err: w.err.pass }), w.err.pass, p.note ? esc(p.note) : "") : ""}
        ${p ? `<div><button class="lnk row" data-wz="adv" aria-expanded="${w.adv}">${icon(w.adv ? "chev-d" : "chev-r", "s12")}Серверы IMAP и SMTP</button>${w.adv ? server() : ""}</div>` : ""}${demo()}`; },
    check: () => { const w = S.wiz, p = wprov();
      const er = w.fail ? `<div class="note er">${icon("alert")}<div><b>Сервер не принял пароль</b><div>${p.auth === "app-password" ? "Обычный пароль от почты здесь не подойдёт. Создайте пароль приложения на сайте провайдера и введите его." : "Проверьте адрес и пароль. Если включена двухфакторная защита, нужен пароль приложения."}</div></div></div>` : "";
      if (V.wizard === "console") return `<div class="con mono" role="log">${w.out.map((l) => `<div class="${l.k}"><span class="muted">[${l.t}]</span> ${esc(l.text)}</div>`).join("")}${w.checks.includes("run") ? '<div class="caret">▌</div>' : ""}</div>${er}`;
      return `<div class="chk">${checkList().map(([t, d], i) => { const s = w.checks[i]; return `<div class="ck ${s}">${s === "ok" ? icon("check") : s === "er" ? icon("x") : s === "run" ? '<span class="spin"></span>' : '<span class="pend"></span>'}<span>${t}</span><span class="mono muted trunc">${i === 2 && s !== "ok" ? "" : esc(d)}</span></div>`; }).join("")}</div>${er}`; },
    settings: () => { const w = S.wiz; return `${fld("name", "Название в дереве", inp("name", w.name, { err: w.err.name }), w.err.name)}
      <div class="field"><label>Цвет</label>${swatches(w.color, 'data-wz="color" data-arg')}</div>
      ${fld("group", "Где показать", `<select class="inp" id="w-group" data-w="group"><option value="">Отдельно, на верхнем уровне</option>${M.tree.filter((n) => n.type === "group").map((g) => `<option value="${g.id}" ${g.id === w.group ? "selected" : ""}>В группе «${esc(g.name)}», рядом с репозиториями</option>`).join("")}</select>`)}
      <div class="field"><label>Загрузить на компьютер</label><div class="seg">${Object.entries(PERIOD).map(([k, v]) => `<button data-wz="period" data-arg="${k}" class="${k === w.period ? "on" : ""}">${v}</button>`).join("")}</div></div>
      <label class="row"><input type="checkbox" class="sw" data-w="notif" ${w.notif ? "checked" : ""}> Уведомлять о новых письмах</label>`; },
  };
  W.pick = (_, el) => { const r = el.getBoundingClientRect(); menu(r.left, r.bottom + 4, M.providers.map((p) => ({ label: p.name, icon: p.id === "imap" ? "server" : "mail", onClick: () => { setProv(p.id); render(); } }))); };
  const WT = { provider: "Где ваша почта?", creds: "Вход в почту", check: "Проверяем подключение", settings: "Как показать учётку" };
  function wizParts() {
    const w = S.wiz, p = wprov(), i = steps().findIndex(([k]) => k === w.step), done = w.checks.length && w.checks.every((c) => c === "ok");
    const nextL = w.step === "provider" ? "Далее" : w.step === "creds" ? (p?.auth === "oauth" ? `Войти через ${p.id === "gmail" ? "Google" : "Microsoft"}` : "Проверить подключение") : w.step === "check" ? "Далее" : "Добавить почту";
    const prev = w.step === "check" ? "creds" : w.step === "settings" ? "creds" : "provider";
    const back = i > 0 && w.oauth !== "wait" ? `<button class="btn" data-wz="step" data-arg="${prev}">Назад</button>` : "";
    const next = w.fail && w.step === "check" ? `<button class="btn p" data-primary data-wz="step" data-arg="creds">Исправить пароль</button>` : `<button class="btn p" data-primary data-wz="next" ${(w.step === "check" && !done) || w.oauth === "wait" || (w.step === "creds" && !p) ? "disabled" : ""}>${nextL}</button>`;
    return { w, i, title: w.step === "check" && w.fail ? "Не получилось войти" : w.step === "check" && done ? "Всё работает" : WT[w.step], body: WB[w.step](), back, next, cmd: p && w.step !== "provider" ? `${w.imap.host || "imap"}:${w.imap.port} ${w.imap.sec}` : "",
      list: (cls, tag = "span") => steps().map(([k, l], n) => `<${tag} class="${cls} ${n === i ? "on" : n < i ? "done" : ""}" ${n === i ? 'aria-current="step"' : ""}><i>${n < i ? icon("check", "s12") : n + 1}</i>${l}</${tag}>`).join("") };
  }
  const xBtn = `<button class="btn g ib sm" data-wz="close" title="Закрыть (Esc)" aria-label="Закрыть">${icon("x")}</button>`;
  const FRAME = {
    dialog: (p) => `<div class="ovl"><div class="dlg wz" role="dialog" aria-label="Добавить почту" style="width:560px"><div class="dlg-h">${icon("mail", "s16")}Добавить почту<span class="grow"></span>${xBtn}</div><div class="stepper">${p.list("st")}</div><div class="dlg-b"><h2>${p.title}</h2>${p.body}</div><div class="dlg-f"><span class="cmd trunc grow">${esc(p.cmd)}</span>${p.back}${p.next}</div></div></div>`,
    sheet: (p) => `<div class="onb wz" role="dialog" aria-label="Добавить почту"><div class="onb-x">${xBtn}</div><div class="onb-c"><div class="dots" aria-label="Шаг ${p.i + 1} из 4">${steps().map((_, n) => `<i class="${n <= p.i ? "on" : ""}"></i>`).join("")}</div><h1>${p.title}</h1>${p.body}<div class="onb-f">${p.back}<span class="grow"></span>${p.next}</div></div></div>`,
    side: (p) => `<div class="sidew wz" role="dialog" aria-label="Добавить почту"><div class="dlg-h">${icon("mail", "s16")}Добавить почту<span class="grow"></span>${xBtn}</div><div class="sidew-b"><div class="vsteps">${p.list("vs", "div")}</div><div class="scroll"><h2>${p.title}</h2>${p.body}</div></div><div class="dlg-f"><span class="cmd trunc grow">${esc(p.cmd)}</span>${p.back}${p.next}</div></div>`,
    console: (p) => `<div class="ovl"><div class="dlg wz" role="dialog" aria-label="Подключить почту" style="width:600px"><div class="dlg-h">${icon("mail", "s16")}Подключить почту<span class="grow"></span>${xBtn}</div><div class="dlg-b"><h2>${p.title}</h2>${p.body}</div><div class="dlg-f"><span class="cmd trunc grow">${p.cmd ? "$ imap connect " + esc(p.cmd) : ""}</span>${p.back}${p.next}</div></div></div>`,
    steps: (p) => `<div class="ovl"><div class="dlg wz" role="dialog" aria-label="Добавить почту" style="width:740px"><div class="dlg-h">${icon("mail", "s16")}Добавить почту<span class="grow"></span>${xBtn}</div><div class="lsteps"><nav>${p.list("vs", "div")}</nav><div class="dlg-b"><h2>${p.title}</h2>${p.body}</div></div><div class="dlg-f"><span class="cmd trunc grow">${esc(p.cmd)}</span>${p.back}${p.next}</div></div></div>`,
  };
  function paintWizard() { const host = $("#wiz"); host.classList.toggle("steady", !!host.firstChild); paint(host, S.wiz ? FRAME[V.wizard](wizParts()) : ""); const c = $(".con", host); if (c) c.scrollTop = c.scrollHeight; }

  // ============================================================ события
  document.addEventListener("click", (e) => {
    const wz = e.target.closest("[data-wz]");
    if (wz) { W[wz.dataset.wz](wz.dataset.arg, wz); render(); return; }
    const el = e.target.closest("[data-act]");
    if (e.target.closest('a[href="#"]')) { e.preventDefault(); toast("Ссылка откроется в браузере", "В макете переход отключён", "inf"); return; }
    if (!el) return;
    ACT[el.dataset.act](el.dataset.arg || "", el, e); render();
  });
  document.addEventListener("contextmenu", (e) => { const el = e.target.closest("[data-ctx]"); if (!el) return; const [k, id] = el.dataset.ctx.split("|"); e.preventDefault(); menu(e.clientX, e.clientY, CTX[k](id)); });
  document.addEventListener("input", (e) => {
    const k = e.target.dataset?.in, w = e.target.dataset?.w;
    if (k) { S[k] = e.target.value; render(); }
    if (w && S.wiz) {
      const v = e.target.type === "checkbox" ? e.target.checked : e.target.value, [a, b] = w.split(".");
      if (b) { S.wiz[a][b] = v; S.wiz.touched = true; } else S.wiz[a] = v;
      if (w === "email") { if (V.wizard === "console") { const d = detect(v); if (d && d !== S.wiz.prov) setProv(d); } guess(); }
      if (S.wiz.err[a]) delete S.wiz.err[a];
      render();
    }
  });
  // перетаскивание узлов дерева между группами
  let drag = null;
  document.addEventListener("dragstart", (e) => { const n = e.target.closest?.("[data-node]"); if (n) { drag = n.dataset.node; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", drag); } });
  document.addEventListener("dragover", (e) => { const d = drag && e.target.closest("[data-drop]"); $$(".drop").forEach((x) => x !== d && x.classList.remove("drop")); if (d) { e.preventDefault(); if (d.dataset.drop) d.classList.add("drop"); } });
  document.addEventListener("drop", (e) => { const d = drag && e.target.closest("[data-drop]"); if (!d) return; e.preventDefault(); let n = null; const cut = (l) => { const i = l.findIndex((x) => x.id === drag && x.type !== "group"); if (i >= 0) n = l.splice(i, 1)[0]; l.forEach((x) => x.children && cut(x.children)); }; cut(M.tree); const g = M.tree.find((x) => x.id === d.dataset.drop); if (g) { g.children.push(n); g.open = true; } else M.tree.push(n); drag = null; render(); });
  document.addEventListener("dragend", () => { drag = null; $$(".drop").forEach((x) => x.classList.remove("drop")); });
  // ручки изменения размеров: data-rz="--переменная|x или y|знак|мин|макс"
  document.addEventListener("mousedown", (e) => {
    const z = e.target.closest("[data-rz]"); if (!z) return; e.preventDefault();
    const [v, ax, s, lo, hi] = z.dataset.rz.split("|"), root = document.documentElement, p0 = ax === "x" ? e.clientX : e.clientY, v0 = parseFloat(getComputedStyle(root).getPropertyValue(v));
    const mv = (ev) => root.style.setProperty(v, Math.max(+lo, Math.min(+hi, v0 + ((ax === "x" ? ev.clientX : ev.clientY) - p0) * +s)) + "px");
    const up = () => { document.removeEventListener("mousemove", mv); document.removeEventListener("mouseup", up); };
    document.addEventListener("mousemove", mv); document.addEventListener("mouseup", up);
  });
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    const t = e.target, typing = t.matches?.("input,textarea,select,[contenteditable=true]"), dlgOpen = $("body > .ovl");
    if (e.key === "Enter" && !e.ctrlKey && (dlgOpen || S.wiz) && !t.matches("textarea,button,select,[contenteditable=true]")) { const b = $$("[data-primary]").pop(); if (b && !b.disabled) { e.preventDefault(); b.click(); } return; }
    if (e.key === "Escape") {
      if (S.wiz) closeWizard(); else if (V.onEsc && V.onEsc()) { /* вариант закрыл своё окно */ } else if (S.main && !(S.inline && S.inline.el.contains(t))) leaveComposer("main"); else if (S.inline) leaveComposer("inline"); else if (typing) t.blur(); else return;
      e.preventDefault(); render(); return;
    }
    if (V.onKey && V.onKey(e)) { e.preventDefault(); render(); return; }
    if (typing || dlgOpen || S.wiz || e.ctrlKey || e.metaKey || e.altKey || S.mode !== "mail") return;
    if (t.closest?.("button") && e.key === "Enter") return;
    const step = (d) => { if (V.stepRow) return V.stepRow(d); const l = threadList(), i = l.findIndex((x) => x.thread === S.thread), n = l[Math.max(0, Math.min(l.length - 1, i + d))]; if (n) openThread(n.thread); };
    const K = { KeyJ: () => step(1), ArrowDown: () => step(1), KeyK: () => step(-1), ArrowUp: () => step(-1), KeyC: ACT.compose, Delete: () => ACT.trash(), Slash: () => { const i = $('[data-k="q"]'); if (i) { i.focus(); i.select(); } } };
    if (S.thread) Object.assign(K, { KeyR: () => startReply("reply"), KeyA: () => startReply("all"), KeyF: () => startReply("fwd"), KeyE: () => ACT.archive(), KeyS: () => ACT.star(S.thread), KeyU: () => ACT.markUnread(), KeyG: () => { const m = threadGit(); if (m) ACT.openGit(m.id); } });
    if (e.key === "?") { keysHelp(); e.preventDefault(); return; }
    if (K[e.code]) { e.preventDefault(); K[e.code](); render(); }
  });

  // ============================================================ запуск
  function start(variant) {
    V = variant;
    document.body.classList.add("v-" + V.id);
    app = h`<main class="app"></main>`;
    document.body.append(app, h`<div id="wiz"></div>`, h`<datalist id="gs-people">${people().filter((p) => !p.bot).map((p) => `<option value="${esc(p.name)}">${esc(p.email)}</option>`).join("")}</datalist>`);
    GS.protoNav(V.id);
    const st = new URLSearchParams(location.search).get("state") || "mail";
    if (V.init) V.init(st);
    if (st === "repo") goRepo("northwind-api", msg("w1"));
    else goMail(V.startAcc || "work", "inbox", V.startThread || "t-pr412");
    if (st === "thread") openThread("t-release");
    if (st === "compose") { ACT.compose(); S.main.to.push(M.people.olga); S.main.subject = "Схема биллинга: вопрос по ключам"; S.main.head(); }
    if (st === "reply") startReply("reply");
    if (st === "empty") { S.folder = "spam"; S.thread = null; }
    if (st.startsWith("add")) openWizard(st.split("-")[1]);
    render();
  }
  window.GSCore = { S, M, R, ACT, start, render, goMail, goRepo, threadList, threadMsgs, curMsg, openThread, openComposer, leaveComposer, isMine, isOpen, unread, plural, cur, msg, SMART, ROLE, LANES, graphSvg, treeHtml, treeHead, foldersHtml, folderCount, folderName, listHtml, emptyList, noThread, rowDense, rowCard, readerCards, searchBox, filterBtns, threadActions, mailBtn, gitStrip, gitChip, labelsHtml, lblChip, attsHtml, attChip, bodyHtml, starBtn, curAttr, EXT, threadGit, msgMenu, addItems, accItems, syncAccount, matchQuery };
})();
