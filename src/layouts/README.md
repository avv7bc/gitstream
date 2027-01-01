# Раскладки панелей

`App.vue` рендерит `<component :is="LAYOUTS[layout]">` (см. `index.ts`) и
передаёт в него панели **слотами**. Раскладка только расставляет их, добавляет
ручки resize и собственные элементы скина (рейка, дорожки, река…).

## Слоты (передаёт App.vue)

| слот | содержимое |
|---|---|
| `repos` | `RepositoriesPanel` (репозитории и почта) |
| `update` | `UpdatePanel` внизу боковой панели или на рейке Focus |
| `branches` | `BranchPanel` для Git, `MailFilters` для почты или `#sql-navigator` для дерева объектов `SqlWorkspace` |
| `graph` | `CommitGraph` (лог + lane-граф, контекстное меню коммитов) |
| `details` | `CommitDetails` |
| `files` | `FileList` (working tree / файлы коммита) |
| `staging` | `StagingPanel` вместо `details` и `files` при выбранной рабочей копии в Staging и GitComet |
| `diff` | `SideBySideDiffView` (unified + side-by-side, выбор строк) |

В режиме почты, SQL или предпросмотра stash слот `workspace` занимает место
`graph`/`details`/`files`/`diff`. При выборе почтового ящика в списке
источников `App.vue` передаёт в него `MailWorkspace`. Панель источников
остаётся доступной для перехода обратно к репозиторию.

Правила:
- Рендерить каждый активный слот один раз. У компонентов есть ref в App и
  глобальные обработчики клавиатуры. Слот `repos` остаётся смонтированным.
  При переключении в почту `BranchPanel` скрывается через `v-show`, а граф,
  файлы и diff размонтируются вместе с обработчиками клавиш Git.
- Toolbar, StatusBar, тосты и диалоги — вне раскладки, в App.vue.

## События раскладки → App

| событие | действие |
|---|---|
| `commit` | открыть диалог коммита |
| `discard` | открыть диалог Discard |
| `action` | `LayoutAction` (index.ts): push, pull, fetch, checkout, stash, create-branch, create-tag, settings, stats, refresh, commit, discard |

## Хуки для стилей в общих компонентах

- CommitGraph: строки `.graph-row.unpushed / .is-head / .is-merge`; линии
  `path.lane-path` (+ `.lane-unpushed` у линий, входящих в незапушенный коммит);
  узел `circle.graph-node` (+ `.is-unpushed / .is-head / .is-merge`); CSS-переменная
  на `:root` `--graph-node-fill` (заливка полого узла). Высота строки графа (24px)
  фиксирована — от неё зависит виртуальный список.
- FileList: `data-state` на `.file-item`, `.state-badge`, `.state-text`
  (FileState; у файлов коммита `modified|unchanged`) и на `.state-filter`
  (`modified|staged|untracked|conflicted`).
- SyncToast: `.toast-btn.recommended`, `.toast-btn-label`.
- CommitDetails: `.commit-subject` / `.commit-body`; сводка рабочей копии
  `.wt-summary` (`.wt-summary-title`, `.wt-ahead`, `.wt-behind`, `.wt-count`).
- AppToolbar: `.toolbar-brand` (`.toolbar-brand-mark`, `.toolbar-brand-name`),
  по умолчанию `display: none`.

### Опциональные элементы (скрыты по умолчанию)

Элементы ниже есть в разметке, но в scoped-стилях компонента (или в
`src/styles/dialogs.css`) у них `display: none`. Скин включает нужные правилом
`:root[data-skin="<id>"] .класс { display: … }`; остальные скины их не видят.
Сейчас все их показывает Graphite.

- AppToolbar: `.toolbar-brand-repo` (`.toolbar-brand-repo-name`,
  `.toolbar-brand-branch`; у бренда класс `.has-repo`), счётчики на Pull/Push
  `.toolbar-count.toolbar-count-behind / -ahead`. Открытое меню — `.open` и
  `aria-expanded` на `.toolbar-btn` и `.fetch-caret` (не скрыто).
- StatusBar: `.statusbar-repo`, `.statusbar-upstream`, `.statusbar-changes`,
  `.statusbar-last-op` (useLastOperation), `.git-output-label`, `.git-output-kbd`.
- RepositoriesPanel: `.repos-head-more`, `.changes-count`, `.ctx-header`.
  Кнопка `.repos-head-add` видна во всех скинах.
  Ветка репозитория — `.repo-branch` без скобок в тексте; скобки рисуют
  `::before/::after` (скин может убрать: `content: none`).
- BranchPanel: имя remote-ветки — `.remote-prefix` + `.branch-short` (не скрыто),
  `.no-upstream-label`, `.ctx-header` (`.ctx-header--name`); иконка строк
  секции Remotes — `.bp-icon--remote-mgmt`.
- CommitGraph: шапка колонок `.graph-header` (`.graph-header-label`), колонка
  `.hash-col`, `.ctx-header` в меню коммита.
- CommitDetails: `.panel-title-sha`, `.panel-title-stats`, `.detail-date`;
  тело сообщения — `.commit-body-sep` + `.commit-body-text` (не скрыто:
  позволяет скину переставить ключи между сабжем и телом через `order`).
- FileList: `.filter-count`; цвета статусов — по `data-state` в
  `:where()`-селекторах (перекрываются обычным селектором скина).
- SideBySideDiffView: `.side-ref`, `.side-stat`, `.path-state` (`.st-m/a/d/r/c/u`),
  `.selection-bar`, `.tab-count`; путь — `.path-dir` / `.path-sep` / `.path-name`,
  заголовок хунка — `.hunk-range` / `.hunk-context` (не скрыто).
- GitOutputPanel: время строки — `.log-ts` (не скрыто).
- Диалоги: `.dialog-subtitle` (DialogSubtitle.vue), `.footer-cmd`
  (DialogFooterCmd.vue), `kbd.btn-kbd` на кнопках футера,
  `.file-status-badge[data-st]` в таблицах Commit/Discard, обёртка `.seg-control`
  у радиогрупп (Pull Mode, Discard Revert to).

## Размеры

`usePanelResize(storageKey, specs)` — общий drag-resize с сохранением в
localStorage. У каждой раскладки свой ключ (`gitstream-layout` у classic,
`gitstream-layout-<id>` у остальных). Классы `.resize-handle-v/-h` — глобальные
(main.css), скин может перекрасить их у себя.

## Раскладки

- `ClassicLayout.vue` — Default, Graphite.
- `FocusLayout.vue` — своя (иконочная рейка, выдвижной навигатор, diff-лист).
- `StagingLayout.vue` — граф и diff в центре, индекс и коммит в правой панели.
- `GitCometLayout.vue` — вкладки веток, файлов и источников слева, три режима истории и diff в центре. При выборе рабочей копии слот `files` доступен слева, а `staging` справа. При выборе коммита `files` переходит под `details`. Метод `revealInspector()` раскрывает правую панель перед фокусом на сообщении коммита.
