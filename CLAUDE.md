# GitStream

Git-клиент с графическим интерфейсом на **Vue.js + Tauri**. Фокус на повседневных Git-операциях с неблокирующим UI.

---

## Рабочие правила

- В рамках этого проекта bash-команды разрешены — не спрашивать подтверждения, не задавать лишних вопросов, действовать автономно. (Разрешение задано в `.claude/settings.local.json`.)

---

## О проекте

GitStream — самостоятельный Git GUI. Приоритет — удобство ежедневной работы с Git: коммиты, ветки, push/pull, просмотр diff.

**Технологии:**
- **Frontend:** Vue.js 3 (Composition API), TypeScript, Vite
- **Backend:** Tauri 2 (Rust)
- **Git:** git CLI (`std::process::Command`), парсинг `--porcelain`/`--format` вывода
- **State management:** Vue composables (ref + invoke), без Pinia

**Архитектура:**

```
┌─────────────────────────────────────┐
│        UI (Vue.js + TypeScript)     │
│  SFC-компоненты, composables        │
├─────────────────────────────────────┤
│        Tauri IPC (invoke)           │
│  #[tauri::command] → JSON           │
├─────────────────────────────────────┤
│        Backend (Rust / Tauri)       │
│  git CLI обёртка                    │
│  query.rs — read-only операции      │
│  mutation.rs — мутации              │
└─────────────────────────────────────┘
```

**Структура проекта:**

```
src/                          # Vue.js frontend
├── components/               # UI-компоненты
│   ├── AppToolbar.vue        # Тулбар: Repository▾/Local▾/Branch▾ + Pull/Push/Fetch
│   ├── RepositoriesPanel.vue # Treeview репозиториев (drag-and-drop)
│   ├── BranchPanel.vue       # Ветки, теги, stashes
│   ├── CommitGraph.vue       # Лог коммитов + lane-граф (графические линии)
│   ├── CommitDetails.vue     # Детали выбранного коммита
│   ├── FileList.vue          # Список файлов со статусами; древовидный режим
│   ├── DiffPanel.vue         # Unified diff
│   ├── SideBySideDiffView.vue # Side-by-side diff + выбор строк
│   ├── DiffLinesPair.vue     # Пара строк (старая/новая) для side-by-side
│   ├── StatusBar.vue         # Строка состояния
│   ├── RefIcon.vue           # Иконки веток/тегов/HEAD
│   ├── toasts/               # Уведомления-тосты (правый нижний угол): ToastCard, Conflict/Pull/SyncToast
│   └── dialogs/              # Модальные диалоги (см. ниже)
├── layouts/                  # Раскладки панелей скинов (Classic/Focus), README.md — контракт слотов и хуков
├── skins/                    # Реестр скинов (registry.ts), превью, компоненты скинов (focus/)
├── components/mail/          # Раздел почты: лента, фильтры, чтение, контекст, редактор, мастер учётки
├── dev/                      # Мок Tauri для запуска фронтенда в браузере (только dev, не попадает в prod)
├── composables/              # State management
│   ├── useRepo.ts            # Текущий репозиторий
│   ├── useFiles.ts           # Статус файлов, stage/unstage/discard, частичный stage, дерево
│   ├── useBranches.ts        # Ветки, теги, stashes, remotes
│   ├── useLog.ts             # Лог коммитов, reset/revert/cherry-pick
│   ├── useDiff.ts            # Diff файлов и коммитов
│   ├── useSideBySideDiff.ts  # Состояние side-by-side diff, выбор строк/хунков
│   ├── useSyncScroll.ts      # Синхронный скролл двух колонок diff
│   ├── useCommit.ts          # Создание коммитов, squash, reword
│   ├── useRemote.ts          # Fetch, pull, push
│   ├── useAuth.ts            # Запрос credentials (askpass) — login/token/passphrase
│   ├── useFileHistory.ts     # История файла (git log --follow), diff на коммите
│   ├── useBlame.ts           # Blame (git blame --porcelain), авторы по строкам
│   ├── useConflicts.ts       # Состояние merge/rebase + accept ours/theirs
│   ├── useFileCompare.ts     # File Compare (diff произвольных ревизий)
│   ├── useStats.ts           # Статистика репозитория
│   ├── useMail.ts            # Почта: учётки, лента, действия, редактор
│   ├── useProgress.ts        # Прогресс/лог git-команд (Git output)
│   ├── useI18n.ts            # Локализация RU/EN
│   ├── useSettings.ts        # Настройки приложения
│   ├── useSkin.ts            # Активный скин и его вариант (data-skin / data-skin-variant на <html>)
│   └── ...                   # useDraggable, useTheme, useUpdate, useVirtualList и др.
├── types/index.ts            # TypeScript-типы (snake_case, как в Rust JSON)
└── styles/                   # CSS: main.css (темы Default), dialogs, toasts; skins/<id>.css — скины (README.md — контракт токенов)

src-tauri/src/                # Rust backend
├── main.rs                   # Tauri bootstrap, регистрация commands
├── commands.rs               # #[tauri::command] — IPC endpoints
├── askpass.rs                # Askpass-мост: self-exec helper для GIT_ASKPASS/SSH_ASKPASS
├── settings.rs               # Чтение/запись настроек приложения
├── app_log.rs                # Логирование git-команд (Git output)
├── mail/                     # Почта (без зависимости от git, кроме патчей)
│   ├── mod.rs                # #[tauri::command] mail_*, системное хранилище ключей (keyring)
│   ├── google.rs             # OAuth Google, PKCE, локальный callback, обновление токенов
│   ├── engine.rs             # Учётки, синхронизация, пометки, перемещение, отправка
│   ├── wire.rs               # Команды IMAP со строгой проверкой ответа (см. ниже)
│   ├── net.rs / smtp.rs      # TLS-соединения IMAP, роли папок / сборка и отправка писем
│   ├── parse.rs              # MIME, выдержка, очистка HTML
│   ├── gitref.rs             # PR/issue/коммит/тег из уведомлений GitHub и GitLab
│   └── store.rs              # Кэш писем в SQLite
└── git/
    ├── mod.rs                # Реэкспорт модулей git
    ├── mail_patch.rs         # git am / format-patch для писем
    ├── types.rs              # Serialize-структуры
    ├── error.rs              # GitError, classify_git_error
    ├── query.rs              # run_git, status, log, branches, tags,
    │                         # stashes, remotes, repo_info, diff, ls-tree, file_log, blame
    ├── graph.rs              # assign_lanes — колонки и линии lane-графа
    └── mutation.rs           # stage, unstage, discard, commit, checkout,
                              # merge, branch/tag ops, fetch, pull, push
```

**Layout UI:**

```
┌──────────────────────────────────────────────────────┐
│  Toolbar: Repository▾ Local▾ | Pull Push Fetch | Branch▾ │
├─────────────┬─────────────────────┬──────────────────┤
│ Repositories│                     │ Commit Details   │
│ (treeview,  │  Commit Graph       │ (SHA, author,    │
│  drag-drop) │  (лог коммитов)     │  date, message)  │
├─────────────┤                     ├──────────────────┤
│ Branches    │                     │ Files            │
│ Tags        │                     │ (статусы файлов) │
│ Stashes     │                     │                  │
├─────────────┴─────────────────────┴──────────────────┤
│  Diff View (Unified / Side-by-side)                  │
├──────────────────────────────────────────────────────┤
│  Status Bar (branch, ahead/behind, status)           │
└──────────────────────────────────────────────────────┘
```

Все панели с drag-resize ручками.

---

## Реализовано

### Операции
- Stage / Unstage / Discard файлов
- **Частичный stage** — выбор строк/хунков в Side-by-side diff, stage/unstage/discard выбранного (`git apply --cached`)
- `git rm` для tracked / disk-delete для untracked
- **Множественное выделение** (Shift / Ctrl-клик) в панели файлов и BranchPanel — групповые операции над выбранным: stage/unstage/commit/discard/remove/delete файлов, batch delete веток, batch delete/push тегов
- **Ctrl+A** — выделить все файлы в FileList (working tree и commit-файлы)
- Commit (с amend), Reword (HEAD — amend; не-HEAD — rebase -i со сценарным редактором)
- Squash нескольких коммитов в один
- Push / Pull / Fetch (с диалогами выбора remote, таймаут сетевых операций); Fetch --prune. Pull = полный `fetch --tags <remote>` + локальный merge/rebase на `<remote>/<branch>` (`integrate_pulled`), чтобы все remote-ветки обновлялись, а не только подтягиваемая (как в SmartGit). Индикатор сетевой операции — крутилка со стрелкой направления (↑ push / ↓ pull, fetch) справа на узле репозитория в панели Repositories (`repoNetworkOps` в `useProgress.ts`); remote и обратный отсчёт — в тултипе; операция привязана к репозиторию по `repoPath`
- **Sync Assistant** — при отклонённом push (non-fast-forward) распознаёт ситуацию и предлагает безопасные решения в один клик (`diagnose.rs` → `Situation`/`Remedy`, `SyncToast.vue`, `useSync.ts`): спец-кейс «переписанный коммит» (одинаковое дерево, разный SHA — amend/rebase) → force-with-lease; настоящее расхождение → pull --rebase / merge. Force-push только через `--force-with-lease` + backup-ref `refs/gitstream/backup/<branch>` для отката; никаких тихих деструктивных действий
- **Аутентификация** — перехват запроса credentials через askpass-мост (self-exec helper): HTTPS login/token, SSH passphrase, host-key confirm; `CredentialDialog` в GUI; чекбокс «Запомнить» включает git credential helper; таймаут сети на паузе, пока открыт диалог; отмена → `AuthCancelled`
- **Управление remote** — add / edit-url / rename / remove (секция Remotes в BranchPanel + контекстное меню)
- **Set upstream** — выбор tracking-ветки для локальной ветки (или снятие трекинга)
- Checkout branch (локальная + remote-ветка с созданием локальной)
- Merge ветки
- Rebase ветки на ветку (с continue/abort через ConflictToast)
- Ветки: create (от HEAD / коммита / другой ветки), rename, delete (с force), batch delete выделенных локальных веток
- Теги: create (lightweight/annotated), delete, push tag, batch delete / push выделенных тегов
- Stash: save (с сообщением, `--include-untracked`), apply, pop, drop
- Reset (soft / mixed / hard), Revert, Cherry-pick — из контекстного меню CommitGraph
- Разрешение конфликтов: accept ours/theirs, abort/continue для merge/rebase/cherry-pick/revert
- Settings dialog (скин и его вариант, цветовая тема, шрифты, таймаут сети, язык RU/EN)

### Горячие клавиши
- **Ctrl+K** — открыть диалог коммита
- **Ctrl+T** — stage выбранных файлов
- **Shift+Ctrl+T** — unstage выбранных файлов
- **Ctrl+G** — checkout выделенной remote-ветки
- **Ctrl+M** — merge выделенной ветки (local или remote)
- **Ctrl+D** — rebase onto выделенной ветки (local или remote)
- **F7** — открыть Create Branch
- **Shift+F7** — открыть Create Tag
- **Alt+O / Ctrl+O** — открыть/закрыть окно Git output (лог git-команд)
- **Alt+P** — тоггл панели параметров (любая раскладка); **Ctrl+P** — тоже, кроме скина Focus
- **Ctrl+P** (скин Focus) — командная палитра; **Ctrl+B** — показать/скрыть навигатор
- **Esc** — закрыть только верхнее окно/диалог

### Просмотр
- **Lane-граф коммитов** — графические линии веток/мержей с цветными колонками (`assign_lanes`), полный обзор репозитория (`--topo-order`), залитые кружки незапушенных коммитов
- Unified + Side-by-side diff с переключателем, синхронным скроллом, виртуальным списком
- Превью бинарных файлов и изображений в diff-панели
- Лог коммитов с деталями (виртуальный список, бесконечная подгрузка при скролле); фильтр коммитов по сообщению / автору / SHA / дате / refs
- Поддержка root-коммитов (без родителей) в diff, деталях и списке файлов
- Список веток / тегов / stash с поиском; шеврон-индикатор текущей ветки; тултип с автором ветки в стиле VSCode (директива `v-tooltip`)
- **Панель файлов**: статусы, древовидный режим (свёртка папок, expand/collapse all, сохранение раскрытия по репо), фильтры состояния как тогглы-кнопки, подсветка папок с изменениями, тоггл «показать все файлы» (включая неизменённые, через `ls-tree`); корректные кириллические пути (`core.quotePath=false`); автовыбор первого файла
- **Git output** — окно лога выполненных git-команд с таймстампами и текстом ошибок
- File compare диалог (произвольные ревизии; показ файла целиком с выравниванием колонок)
- Stats — статистика репозитория
- i18n (русский / английский)
- **Обновления** (`updater.rs`, `useUpdate.ts`, `UpdatePanel.vue`) — проверка GitHub Releases при старте и каждые 6 ч. Постоянное уведомление в общем стеке `useToast`. Крестик скрывает версию, «Обновить» запускает загрузку с прогрессом в той же карточке, установку и перезапуск. Проверка SHA-256 при загрузке и перед установкой. AppImage обновляется вместе с ярлыком, deb/rpm устанавливается через pkexec. На прочих платформах открывается страница релиза. В «Параметры → Обновления» можно проверить вручную, вернуть уведомление и открыть описание релиза. Для разработки есть `?mockUpdate=appimage|deb|hold|fail|manual|pending|offline`.
- **AppImage-интеграция** (`desktop_entry.rs`) — при запуске из AppImage пишет `~/.local/share/applications/GitStream.desktop` — то же имя и `StartupWMClass=gitstream`, что у deb/rpm (закреплённый значок из deb-эпохи продолжает работать, без дублей на панели); ярлык `gitstream.desktop` от 1.3.0–1.3.1 удаляет; иконки hicolor
- **Окружение дочерних процессов** (`shell_env.rs`) — PATH login-shell при старте (хуки с node/nvm из меню); все внешние программы запускать через `shell_env::command`/`tokio_command` — они вычищают переменные AppImage (`LD_LIBRARY_PATH`, `PYTHONHOME`, `APPDIR`…)

### Repositories (treeview)
- Drag-and-drop: репозитории в папки, папки в папки, на верхний уровень
- Двойной клик — переключение на репозиторий
- **Open / init** — добавление существующего репозитория или `git init` в пустой/не-git папке (`do_init`)
- **Clone** — клонирование по URL в выбранную папку с прогрессом (`do_clone`, async через `run_network_git`)
- Контекстное меню: Add Repository, Clone Repository, Add Group, Delete

### Диалоги
- **Commit** — сообщение, amend, индикатор длины строки, Commit & Push
- **Push / Pull** — выбор remote, force/rebase, behind-счётчик
- **Checkout** (локальная) и **Checkout Remote** (с созданием локальной)
- **Create Branch** — имя, start point, опц. checkout
- **Rename Branch** — переименование локальной ветки
- **Add Tag** — lightweight / annotated, target, force
- **Stash Save** — сообщение, include-untracked
- **Squash / Reword** — операции над коммитами
- **Discard** — подтверждение с выбором файлов
- **File Compare** — diff между двумя ревизиями файла
- **Stats** — статистика репозитория
- **Settings** — тема, шрифты, таймаут сети, язык
- **Add Repository / Add Group / Rename Node** — управление treeview
- **Confirm** — универсальный диалог подтверждения, опц. список затрагиваемых объектов
- **Quit** — подтверждение выхода при закрытии окна (`onCloseRequested` → preventDefault → ConfirmDialog → `destroy()`)
- **Credential** — запрос логина/пароля/токена/SSH-passphrase (askpass), host-key confirm, чекбокс «Запомнить»
- **File History** — история коммитов файла (`git log --follow`), diff файла на выбранном коммите, фильтр, переход к коммиту в графе (из контекстного меню FileList)
- **Blame** — авторы по строкам (`git blame --porcelain`), gutter с sha/автором/датой на старте группы коммита, клик по строке → переход к коммиту (из контекстного меню FileList)
- Все диалоги draggable за header и закрываются по Esc

### Почта
- Email и ящики выбираются в общем списке источников RepositoriesPanel. В режиме почты MailFilters заменяет ветки, MailWorkspace занимает слот workspace, а MailToolbar и MailStatusBar заменяют панели Git. Мастер подключения и настройки ящика остаются диалогами. При открытой почте git-клавиши отключены
- Единая лента всех учёток: переписки по Message-ID/References (`utils/mailThreads.ts`), отборы («Ждут ответа», «С вложениями»…), поиск `from: has: is:` по загруженным письмам
- Патч из письма можно вручную применить в выбранном репозитории через `git am --3way` (при неудаче — `am --abort`)
- Пароли хранятся в системном хранилище ключей. Без TLS пускаем лишь на localhost. Внешние картинки в HTML-письмах по умолчанию загружаются автоматически. В режиме «По запросу» действуют кнопка показа и список разрешённых отправителей.
- HTML писем: очистка в `parse.rs` (ammonia + свой список CSS) и показ в shadow root (`MailHtml.vue`). Другим путём HTML письма в DOM не вставлять
- **Не использовать** потоковые `list`/`uid_search`/`uid_fetch` из async-imap: при обрыве и отказе сервера они возвращают неполный успех, и синхронизация стёрла бы кэш. Только `wire.rs`
- Недописанное письмо всегда уходит в черновики, в том числе при уходе из раздела
- Gmail поддерживает вход через системный браузер с OAuth 2.0 и PKCE либо пароль приложения. Токены обрабатывает Rust. Для Google разрешены только серверы Gmail с TLS и XOAUTH2. Настройка Desktop app описана в README. Outlook/Microsoft 365 пока не поддерживается
- Проверка на живом сервере: `scripts/mail-test-server.sh` (docker), в браузере — мок `src/dev/mockMail.ts` (`?mockMail=empty` — без учёток)

### Скины (2.0)
- Скин = палитра (свои light/dark варианты) + шрифты (@fontsource, латиница+кириллица) + форма панелей + опционально раскладка. Выбор — Settings → Appearance: Skin (карточки с превью), вариант — «Appearance: Вариант скина»; цветовые темы (`data-theme`) работают только в Default
- Скины: **Default** (прежний интерфейс), **Graphite** (дизайн A из `docs/design/A/`: плотный графит, тонкие линии, синий акцент, моно-чипы refs), **Focus** (иконочная рейка, выдвижной навигатор, diff-лист, палитра Ctrl+P)
- `useSkin` ставит `data-skin`/`data-skin-variant` на `<html>`, выбор в localStorage (`gitstream-skin`, `gitstream-skin-variant:<id>`); `?skin=&variant=` — только в dev
- CSS скина — только под `:root[data-skin="<id>"]` (`src/styles/skins/README.md`); App.vue передаёт панели слотами в `<component :is="LAYOUTS[layout]">` (`src/layouts/README.md`): события `commit`/`discard`/`action`
- Опциональные элементы в общих компонентах (репо/ветка в тулбаре, счётчики Pull/Push, upstream/сводка/последняя операция в статус-баре, колонка SHA и шапка графа, подзаголовки и превью git-команды в диалогах, `.ctx-header` и др.) скрыты по умолчанию, скин включает их через `display` — список в `src/layouts/README.md`
- Хуки для стилей в общих компонентах: классы строк/узлов/линий графа, CSS-переменные `--graph-node-fill`/`--lane-1..6`, `data-state` в FileList, `.toolbar-brand`, сводка рабочей копии в CommitDetails
- Шрифты в настройках: пустое значение = «шрифт скина»; явный выбор перекрывает скин
- Dev: `npm run dev` в браузере → мок Tauri (`src/dev/`) с репозиторием-образцом; `?preset=`/`?act=` — сценарии; `scripts/skin-shot.sh <port> <skin> <variant> <out.png> [preset]` — скриншоты headless Chrome

### Архитектура
- **Tauri IPC** — `#[tauri::command]` endpoints (query + mutation)
- **Git CLI** — парсинг `--porcelain=v2` (status), `--format` с NUL-разделителями (log, branches, tags), unified diff
- **Composables** — реактивное состояние через Vue ref(), автообновление после мутаций
- **Уведомления** — немодальные тосты в правом нижнем углу (стиль Telegram, `toasts/`, `useToast.ts` → `showToast`); каждое сообщение дублируется в Git output (`logNotice`); успешные скрываются сами
- **ConflictToast** — реагирует на состояние репозитория (merge/rebase/cherry-pick/revert), accept ours/theirs, continue/abort
- **Обработка ошибок** — classify_git_error: auth, network, conflict, hint-подсказки
- **Сетевые операции** — async + spawn_blocking, настраиваемый таймаут (см. memory)
- **Аутентификация (askpass-мост)** — GitStream выставляет себя как `GIT_ASKPASS`/`SSH_ASKPASS`; git запускает этот же бинарь, тот по TCP+nonce запрашивает значение у GUI (`askpass.rs`); таймаут расходуется только когда нет открытого prompt'а; персистентность — через `credential.helper`
- **i18n** — кастомный composable `useI18n`, словари RU/EN

---

## Дорожная карта

Базовая дорожная карта (частичный stage, stash, create branch, reset/revert/cherry-pick,
разрешение конфликтов, rebase) закрыта. Следующий слой возможных направлений:

- **Blame view** — авторы по строкам файла, переход к коммиту
- **File history** — лог коммитов конкретного файла
- **Reflog** — просмотр reflog с возможностью восстановления
- **Управление remote** — add/remove/set-url, upstream-трекинг, prune
- **Поиск/фильтрация в логе по файлу** (фильтр по сообщению/автору/SHA/дате/refs уже есть — клиентский, по загруженным коммитам)
- **git init / open** — инициализация репозитория, открытие локальной папки
- **Syntax highlighting в diff**, word-level diff
- **Interactive rebase UI**, 3-way conflict resolver
- **Аутентификация** — login/password, SSH passphrase, credentials cache
- **Прочее** — GPG signing, Git-Flow, Submodules, LFS, bisect, patches, bundles, archive

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
