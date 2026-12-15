# Скины GitStream

Скин — визуальный язык интерфейса целиком: палитра (свои светлый и тёмный
варианты), шрифты, форма панелей, плотность, вид графа, diff, тостов и диалогов,
а для части скинов — раскладка панелей (`src/layouts/`).

## Как включается

- Реестр — `src/skins/registry.ts` (id, раскладка, вариант по умолчанию, превью).
- `useSkin()` (`src/composables/useSkin.ts`) ставит на `<html>`:
  - `data-skin="<id>"` — `default | fjord | focus | moss | riverline | workbench`;
  - `data-skin-variant="light|dark"` — уже разрешённый вариант (system → по ОС);
  - `data-theme` в не-Default скинах = `light`/`dark` по варианту (цветовые
    темы работают только в Default).
- Выбор хранится в localStorage (`gitstream-skin`, `gitstream-skin-variant:<id>`).
- В dev можно открыть `?skin=<id>&variant=<light|dark>` — переопределяет выбор
  без записи в localStorage (для превью и скриншотов).

## Правила для файла скина `src/styles/skins/<id>.css`

1. **Каждое** правило — только под `:root[data-skin="<id>"]`. Ни одного
   глобального селектора: файлы всех скинов подключены одновременно.
2. Палитра: оба варианта задаются токенами:
   ```css
   :root[data-skin="fjord"][data-skin-variant="dark"]  { --bg-primary: …; … }
   :root[data-skin="fjord"][data-skin-variant="light"] { --bg-primary: …; … }
   ```
   Специфичность `(0,3,0)` выше, чем у тем `:root[data-theme=…]` `(0,2,0)`.
3. Шрифты — только локальные, из `@fontsource/*` (уже установлены, все с
   кириллицей), `@import` в начале файла:
   | скин | интерфейс | моно |
   |---|---|---|
   | fjord | Manrope | JetBrains Mono |
   | focus | Geist | Geist Mono |
   | moss | Nunito Sans | Fira Code |
   | riverline | Golos Text | JetBrains Mono |
   | workbench | Onest | IBM Plex Mono |

   Задавайте `--font-sans` / `--font-mono` под `:root[data-skin="<id>"]`.
   Если пользователь выбрал шрифт в настройках, он пишется inline-стилем на
   `<html>` и перекрывает скин — так и задумано. Размеры шрифта (`--font-size*`)
   задаёт пользователь, скин их не трогает.
4. Стили компонентов перекрываются селекторами вида
   `:root[data-skin="<id>"] .commit-row { … }` — специфичность выше, чем у
   scoped-стилей компонента (`.commit-row[data-v-…]`).
5. Никаких внешних URL. Картинки/текстуры — CSS-градиенты или inline data: SVG.
6. `prefers-reduced-motion` — анимации скина выключаются.

## Токены (контракт)

Цвета темы (переопределяйте все в обоих вариантах):

| токен | смысл |
|---|---|
| `--bg-primary` | основной фон (граф, diff) |
| `--bg-secondary` | сайдбары, панели |
| `--bg-tertiary` | поля ввода, заголовки |
| `--bg-surface`, `--bg-hover`, `--bg-active` | поверхности, hover, выделение |
| `--text-primary`, `--text-secondary`, `--text-muted` | текст |
| `--border`, `--border-subtle` | границы |
| `--accent`, `--accent-hover` | акцент |
| `--green`, `--red`, `--yellow`, `--blue`, `--purple`, `--teal`, `--orange` | семантика (статусы файлов, added/deleted…) |
| `--unpushed` | незапушенные коммиты в графе |
| `--diff-added-bg`, `--diff-added-line`, `--diff-removed-bg`, `--diff-removed-line`, `--diff-word-added-bg`, `--diff-word-removed-bg` | diff |
| `--statusbar-bg`, `--statusbar-fg`, `--statusbar-fg-muted`, `--statusbar-hover` | строка состояния |
| `--lane-1` … `--lane-6` | цвета линий lane-графа |
| `--bg-tooltip` | фон тултипов |

Форма: `--radius`, `--radius-lg`, `--toolbar-height`, `--statusbar-height`.
