/* Классический каркас GitStream: левая колонка, центр, правая колонка, нижняя панель.
   Весь каркас используют варианты A и D, остальные берут из него только вид репозитория. */
(function () {
  "use strict";
  const { icon, esc, avatar, fmtDate, fmtTime, fmtFull } = GS, C = GSCore, { S, M, R } = C;
  const rz = (v, ax, s, lo, hi) => `<div class="rz${ax}" data-rz="${v}|${ax}|${s}|${lo}|${hi}"></div>`;

  /** Колонки репозитория: дерево с ветками, граф, детали с файлами, diff */
  const repoCols = () => frame("branches", "graph", "details", "files", "diff", "height:150px");
  function frame(lb, main, rt, rb, bottom, rbStyle = "max-height:150px") {
    return `<div class="cols"><div class="rows" style="width:var(--wl);flex:none"><div class="panel" data-r="treePane" style="height:var(--hl);flex:none"></div>${rz("--hl", "y", 1, 120, 560)}<div class="panel" data-r="${lb}" style="flex:1"></div></div>${rz("--wl", "x", 1, 190, 420)}
      <div class="panel" data-r="${main}" style="flex:1"></div>${rz("--wr", "x", -1, 260, 620)}
      <div class="rows" style="width:var(--wr);flex:none"><div class="panel" data-r="${rt}" style="flex:1"></div><div class="hsep"></div><div class="panel" data-r="${rb}" style="flex:none;${rbStyle}"></div></div></div>
      ${rz("--hb", "y", -1, 160, 620)}<div class="panel" data-r="${bottom}" style="height:var(--hb);flex:none"></div>`;
  }
  R.treePane = () => C.treeHead("Репозитории и почта") + C.treeHtml({ all: true });
  R.none = () => "";

  // ---------- почта в классических панелях
  R.folders = () => `<div class="ph"><span class="pt grow">Папки</span><button class="btn g ib sm" data-act="sync" title="Получить почту" aria-label="Получить почту">${icon("refresh")}</button></div><div class="scroll" data-scroll="fold" style="padding:4px 0">${C.foldersHtml()}</div>`;
  R.mailTools = () => R.mailTool() + (S.thread ? `<span class="sep"></span>${C.mailBtn("reply", "reply", "Ответить", "R", "", true)}${C.mailBtn("archive", "archive", "В архив", "E", "", true)}${C.mailBtn("trash", "trash", "Удалить", "Del", "", true)}` : "");
  R.tool = () => (S.mode === "repo" ? R.repoTool() : R.mailTools());
  R.mailDetails = () => {
    const m = S.thread && C.curMsg();
    if (!m) return `<div class="ph"><span class="pt">Письмо</span></div>${C.noThread()}`;
    const ms = C.threadMsgs(), g = m.git ? m : C.threadGit(), kv = (k, v) => `<span class="muted">${k}</span><div class="wrap">${v}</div>`, who = (l) => `<span>${l.map((p) => `<span title="${esc(p.email)}">${esc(M.accounts.some((a) => a.email === p.email) ? "Вы" : p.name || p.email)}</span>`).join(", ")}</span>`;
    return `<div class="ph"><span class="pt grow">Письмо</span>${C.mailBtn("replyAll", "reply-all", "Ответить всем", "A")}${C.mailBtn("forward", "forward", "Переслать", "F")}${C.mailBtn("moveMenu", "folder", "Переместить", "")}${C.mailBtn("labelMenu", "label", "Метки", "")}</div>
      <div class="scroll det" data-scroll="det:${S.thread}"><div class="row" style="align-items:flex-start;gap:10px">${avatar(m.from, "s36")}<div class="grow"><h2>${esc(m.subject)}</h2></div>${C.starBtn(S.thread, ms.some((x) => x.starred))}</div>
      <div class="kv">${kv("От", `${esc(C.isMine(m) ? "Вы" : m.from.name)} <span class="muted">${esc(m.from.email)}</span>`)}${kv("Кому", who(m.to))}${m.cc?.length ? kv("Копия", who(m.cc)) : ""}${kv("Дата", `<span class="mono">${fmtFull(m.date)}</span>`)}${m.labels.length ? kv("Метки", C.labelsHtml(m)) : ""}</div>
      ${g ? gitBox(g) : ""}
      ${ms.length > 1 ? `<div class="sh" style="padding:0;margin-top:12px">Переписка <span class="cn">${ms.length}</span></div>${ms.map((x) => `<button class="mlrow ${x === m ? "on" : ""}" data-act="msgSel" data-arg="${x.id}">${avatar(x.from, "s20")}<span class="trunc grow">${x.draft ? "Черновик: " : ""}${esc(x.snippet)}</span><span class="mono muted">${fmtDate(x.date)}</span></button>`).join("")}` : ""}</div>`;
  };
  const gitBox = (m) => { const g = m.git; return `<div class="gbox"><div class="row wrapr">${icon("repo")}<b>${esc(M.repos[g.repo].name)}</b>${g.pr ? `<span class="chip stc">PR #${g.pr}</span>` : ""}${g.issue ? `<span class="chip stc">Issue #${g.issue}</span>` : ""}${g.tag ? `<span class="chip tag">${esc(g.tag)}</span>` : ""}${g.branch ? `<span class="chip loc">${esc(g.branch)}</span>` : ""}${g.sha ? `<span class="mono sec">${g.sha}</span>` : ""}</div><button class="btn sm" data-act="openGit" data-arg="${m.id}" title="G">${icon("branch")} Открыть в репозитории</button></div>`; };
  R.mailFiles = () => { const m = S.thread && C.curMsg(), l = m?.attachments || [];
    return `<div class="ph"><span class="pt grow">Вложения</span><span class="cn">${l.length}</span></div><div class="scroll">${l.map((a, i) => { const [t, c] = C.EXT[a.type] || ["FILE", "var(--t2)"]; return `<div class="tr" style="padding-left:10px;height:26px" data-act="attach" data-arg="${m.id}|${i}"><span class="extb" style="--c:${c};padding:3px 4px">${t}</span><span class="trunc grow">${esc(a.name)}</span>${a.type === "patch" ? `<button class="btn sm" data-act="patch" data-arg="${m.id}">Применить патч</button>` : ""}<span class="mono muted">${a.size}</span></div>`; }).join("") || '<div class="muted" style="padding:10px 12px">В письме нет вложений</div>'}</div>`; };
  /** Нижняя панель: письмо слева, ответ справа — как side-by-side diff */
  R.mailBottom = () => {
    const m = S.thread && C.curMsg(), ms = m ? C.threadMsgs() : [], i = ms.indexOf(m), V = GSClassic.views || [["text", "Письмо"], ["source", "Исходник"]];
    const tabs = `<button class="tab ${S.bottomTab === "mail" ? "on" : ""}" data-act="bottomTab" data-arg="mail">Письмо</button>${S.main && GSClassic.newInBottom ? `<button class="tab ${S.bottomTab === "new" ? "on" : ""}" data-act="bottomTab" data-arg="new">${icon("pen", "s12")}Новое письмо</button>` : ""}<button class="tab ${S.bottomTab === "log" ? "on" : ""}" data-act="bottomTab" data-arg="log">Журнал почты <span class="cn">${S.log.length}</span></button>`;
    let body, tools = "";
    if (S.bottomTab === "log") body = `<div class="scroll log mono" data-scroll="log">${S.log.map((l) => `<div class="${l.kind}"><span class="muted">${l.t}</span> ${esc(l.text)}</div>`).join("")}</div>`;
    else if (S.bottomTab === "new" && S.main) body = '<div data-slot="main" style="flex:1;min-height:0;display:flex"></div>';
    else if (!m) body = C.noThread();
    else {
      tools = `${ms.length > 1 ? `<span class="sec">Письмо <b>${i + 1}</b> из ${ms.length}</span><button class="btn g ib sm" data-act="msgStep" data-arg="-1" ${i ? "" : "disabled"} title="Предыдущее в переписке" aria-label="Предыдущее в переписке">${icon("chev-u")}</button><button class="btn g ib sm" data-act="msgStep" data-arg="1" ${i < ms.length - 1 ? "" : "disabled"} title="Следующее в переписке" aria-label="Следующее в переписке">${icon("chev-d")}</button><span class="sep"></span>` : ""}<span class="seg">${V.map(([k, l]) => `<button class="${S.view === k ? "on" : ""}" data-act="view" data-arg="${k}">${l}</button>`).join("")}</span>`;
      const text = GSClassic.view && GSClassic.view(m);
      const pane = `<div class="scroll mpane" data-scroll="m:${m.id}"><div class="row mfrom"><b>${esc(C.isMine(m) ? "Вы" : m.from.name)}</b><span class="mono muted">${fmtFull(m.date)}</span></div>${text || `<div class="mail-body">${C.bodyHtml(m)}</div>`}${C.attsHtml(m)}</div>`;
      body = S.inline ? `<div class="split">${pane}<div class="vsep"></div><div data-slot="inline" class="mreply"></div></div>` : pane;
    }
    return `<div class="ph">${tabs}<span class="grow"></span>${tools}</div>${body}`;
  };
  window.GSClassic = { rz, repoCols, frame, views: null, view: null, newInBottom: false,
    shell: (inner, tool = "tool") => `<div class="toolbar"><div data-r="${tool}" style="flex:1"></div><div data-r="toolEnd"></div></div>${inner}<div class="statusbar" data-r="status"></div>` };
})();
