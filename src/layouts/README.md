# Раскладки панелей

`App.vue` рендерит `<component :is="LAYOUTS[layout]">` (см. `index.ts`) и
передаёт в него панели **слотами**. Раскладка только расставляет их, добавляет
ручки resize и собственные элементы скина (рейка, дорожки, река…).

## Слоты (передаёт App.vue)

| слот | содержимое |
|---|---|
| `repos` | `RepositoriesPanel` |
| `branches` | `BranchPanel` (ветки, теги, stashes, remotes) |
| `graph` | `CommitGraph` (лог + lane-граф, контекстное меню коммитов) |
| `details` | `CommitDetails` |
| `files` | `FileList` (working tree / файлы коммита) |
| `diff` | `SideBySideDiffView` (unified + side-by-side, выбор строк) |

Правила:
- Каждый слот рендерится **ровно один раз** (компоненты держат ref'ы в App и
  глобальные клавиатурные обработчики). Можно прятать через `v-show`/CSS, но не
  рендерить дважды и не пропускать: `graph`, `branches`, `repos` нужны всегда
  (App вызывает методы их ref'ов — горячие клавиши F7, Ctrl+G/M/D, фокус графа).
  `files`/`details` можно не показывать, если раскладка даёт им замену, но
  компонент лучше смонтировать (v-show), чтобы не терять клавиши Ctrl+T/Ctrl+A.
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

## Размеры

`usePanelResize(storageKey, specs)` — общий drag-resize с сохранением в
localStorage. У каждой раскладки свой ключ (`gitstream-layout` у classic,
`gitstream-layout-<id>` у остальных). Классы `.resize-handle-v/-h` — глобальные
(main.css), скин может перекрасить их у себя.

## Раскладки

- `ClassicLayout.vue` — Default, Fjord.
- `FocusLayout.vue` — своя (иконочная рейка, выдвижной навигатор, diff-лист).
