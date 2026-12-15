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

## API графа

`inject(GRAPH_API)` (`index.ts`) — `openContextMenu(oid, x, y)` и `focus()` у
CommitGraph, для собственных элементов раскладки (например, правый клик по реке).

## Хуки раскладки

`inject(LAYOUT_HOOKS)` (`index.ts`):
- `setCommitHandler(fn)` — перехват общего запроса коммита (Ctrl+K, Commit в
  тулбаре, двойной клик по Working Tree). `fn()` возвращает true, если раскладка
  обработала запрос сама (например, фокус в форму коммита), иначе App открывает
  диалог коммита.
- `setFocusHandler(fn)` — куда вернуть фокус после reword/squash (по умолчанию —
  список коммитов). Регистрировать в `onMounted`, снимать `null` в `onUnmounted`.

## Хуки для стилей в общих компонентах

- CommitGraph: строки `.graph-row.unpushed / .is-head / .is-merge`; линии
  `path.lane-path` (+ `.lane-unpushed` у линий, входящих в незапушенный коммит);
  узел `circle.graph-node` (+ `.is-unpushed / .is-head / .is-merge`); скрытая
  альтернативная форма узла `path.graph-bud` (те же модификаторы); CSS-переменные
  на `:root`: `--graph-node-fill` (заливка полого узла), `--graph-lane-step`
  (шаг колонок, px, 6–40, по умолчанию 14), `--graph-curve: organic` (плавные
  S-кривые). Высота строки графа (24px) фиксирована — от неё зависит виртуальный список.
- FileList: `data-state` на `.file-item`, `.state-badge`, `.state-text`
  (FileState; у файлов коммита `modified|unchanged`) и на `.state-filter`
  (`modified|staged|untracked|conflicted`).
- SyncToast: `.toast-btn.recommended`, `.toast-btn-label`, `.toast-btn-detail`
  (пояснение, по умолчанию скрыто).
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

- `ClassicLayout.vue` — Default, Fjord, Moss.
- `FocusLayout.vue`, `WorkbenchLayout.vue`, `RiverlineLayout.vue` — свои.
