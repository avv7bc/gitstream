# GitStream

A desktop Git client for Linux, macOS, and Windows. Review diffs, stage individual lines, and sync branches from a graphical commit history.

[Download an installer](https://github.com/avv7bc/gitstream/releases/latest) · [Build from source](#getting-started)

![GitStream](docs/screenshot.png)

## Features

### File operations
- **Stage / Unstage / Discard** with a single click or via context menu
- File statuses: modified, added, deleted, renamed, untracked, conflicted
- **Tree view** of changed files with collapsible folders, expand/collapse all, and per-repo expansion memory
- **Show all files** toggle — list the entire working tree (including unchanged files) via `ls-tree`, with changed folders highlighted
- State filters as toggle buttons (modified / staged / untracked / …)
- Correct Cyrillic / non-ASCII paths (`core.quotePath=false`)
- **Unified** and **side-by-side** diff views with a toggle, synced scroll, and virtual list

### Commits
- Commit dialog with a file table and checkboxes — pick what to commit without manually touching the index
- Subject line length indicator (50/72)
- **Amend** to fix the last commit
- **Commit & Push** button — commit and push in one action
- **Partial stage** — select individual lines/hunks in the side-by-side diff, then stage/unstage/discard the selection
- **Multi-select** (Shift/Ctrl+click) for batch stage, unstage, commit, discard, or delete

### History
- Commit graph with **lane-allocated branch/merge lines** in colored columns (full-repo, topological order)
- Branches, tags, HEAD, and remote tracking shown on the graph
- Highlights unpushed commits (filled circles)
- Working Tree / Index row above the graph — double-click opens the commit dialog
- Selected commit details: author, date, message, changed files
- Filter commits by message, author, SHA, date, or ref name
- **File History** — commit log of a single file (`git log --follow`), its diff at the selected commit, and jump-to-commit in the graph
- **Blame** — per-line authorship (`git blame --porcelain`) with a commit/author/date gutter; click a line to jump to its commit

### Branches, tags, stash
- Local and remote branch list with ahead/behind indicators
- Checkout, rename, delete branches (including batch delete)
- Checkout a remote branch as a new local branch — upstream tracking set automatically
- **Open in Separate Worktree…** from a local branch's context menu to work on that branch in another folder while keeping your current working copy
- Tags and stash entries in the left panel
- Create, delete, and push tags; batch delete/push selected tags
- Create, apply, pop, and drop stashes. **Stash Selected Files** saves only the chosen paths. **Pop and Restore Staging** restores staged and unstaged changes.

### Remote operations
- **Pull** updates the current branch from its configured upstream with Merge, Rebase, or Fast-forward only. The dialog shows the target and can remember options per repository.
- **Stash and Pull** temporarily saves local work, then restores staged and unstaged changes after Pull. Including untracked files is optional. If restoring stops on a conflict, the backup remains in Stashes.
- **Push** sets upstream tracking. The Sync Assistant's force-push action uses `--force-with-lease` and saves the previous remote tip under `refs/gitstream/backup/`.
- **Fetch** updates remote-tracking refs. The toolbar supports Fetch, Fetch all, and Fetch all (prune). The Remotes section also supports fetching one remote.
- **Sync Assistant** diagnoses non-fast-forward push rejections. It can offer a guarded force push for rewritten commits or open the Pull dialog with Merge or Rebase selected.
- **Background Fetch** runs on first open per session by default. In **Settings → Network**, choose a recurring interval to refresh incoming commit counts while the repository is open. Incoming commits and failed background fetches appear beside the repository.
- **Remote management** — add / edit URL / rename / remove remotes (Remotes section in the Branches panel)
- **Set upstream** — pick the tracking branch for a local branch (or unset it)
- Per-repository network activity indicator — a spinner with a direction arrow (up = push, down = pull / fetch) next to the repository name in the Repositories tree; remote name and timeout countdown in the tooltip
- Configurable network timeout

### Authentication
- **In-app credential prompt** for HTTPS (login / token) and SSH key passphrase, via an askpass bridge — no silent hangs
- SSH host-key confirmation prompt
- **Remember** checkbox — enables a git credential helper so git persists credentials between operations
- Network timeout pauses while a credential dialog is open; cancelling a prompt is reported cleanly, not as a crash

### Merge / Rebase / Conflict resolution
- **Conflict preview** before Merge or Rebase lists potential conflicts between committed branch tips. For a remote branch it uses the last fetched state.
- **Conflict editor** lets you choose either side, combine both sides, or edit the result for each text conflict block before staging.
- Continue or abort a Merge, Rebase, Cherry-pick, or Revert. Accept either side for a whole conflicted file.

### Log operations
- Reset (soft / mixed / hard), Revert, Cherry-pick from the commit graph context menu
- Squash multiple commits, Reword commit message
- **Local → Recover Local Operations…** restores a deleted local branch or undoes a supported Amend or Rebase on the current branch.

### Sources and email

The Sources tree groups local repositories and IMAP accounts together. Click **+ → Add email account…** or right-click a group to put an account in it. Enter a display name, email address, IMAP server, implicit TLS port (normally 993) and app password. For Gmail use `imap.gmail.com` and an app password generated with Google two-step verification. Providers that require OAuth-only sign-in are currently unsupported.

- Click a mailbox to switch to its folders, message list and reader. Click a repository to return to Git. The open Git selection and each mailbox's reading position are kept during the session.
- The current folder and inbox counter refresh every two minutes. Pages contain 75 messages. Type to filter the visible page, or press Enter to search the folder on the server. Unread and Starred filter the inbox.
- Previewing the first message leaves its read flag intact. Click to mark a message read. Stars, read flags and moves are applied on the server. Archive, Spam and Trash use server folders and require IMAP MOVE. There is no permanent delete or send operation.
- HTML is sanitized and sandboxed with remote resources disabled. Attachments are saved through a native file chooser. The message size limit is 25 MiB including attachments.
- Links to matching local commits open the graph without checking out a branch. Matching uses the loaded history, or the latest 500 commits for another registered repository identified by its folder name.

Passwords are kept in the OS keychain (Secret Service on Linux, Keychain on macOS, Credential Manager on Windows). The app stores an **unencrypted** SQLite cache under the application local data directory in `mail/` with up to 128 header pages and 64 MiB of opened messages per account. Right-click an account and choose **Disconnect account** to remove its saved credential and cache. The server mailbox is preserved.

### Repository manager
- Treeview of open repositories with folder grouping
- Folders (groups) kept sorted alphabetically; repositories keep their order
- Drag-and-drop: repos into groups, groups into groups
- Double-click to switch repository
- **Open / init** — add an existing repository or initialize a new one in an empty/non-Git folder (`git init`)
- **Clone** — clone a remote repository by URL into a chosen directory, with live progress
- Context menu: Add Repository, Clone Repository, Create Group, Delete

### Keyboard shortcuts
- **Ctrl+K** — open commit dialog
- **Ctrl+T** — stage selected files
- **Shift+Ctrl+T** — unstage selected files
- **Ctrl+M** — merge branch
- **Ctrl+D** — rebase branch
- **Ctrl+G** — checkout the selected remote branch
- **Alt+Page Down** — open Pull
- **Alt+Page Up** — open Push
- **F7** — create branch
- **Shift+F7** — create tag
- **Ctrl+A** — select all files in the file panel
- **Alt+O / Ctrl+O** — toggle the Git output window
- **Alt+P** — toggle the parameters panel (layout-independent)
- **Ctrl+P** — command palette (Focus skin; in other skins it toggles the parameters panel)
- **Ctrl+B** — show/hide the navigator (Focus skin)
- **Esc** — close only the topmost dialog/window

### Skins
Skins change the whole look of the app — palette, fonts, panel shapes and, for Focus, the panel layout. Pick one in **Settings → Appearance: Skin**; every skin except Default has its own light and dark variant (or follows the OS).

![GitStream skins](docs/skins.jpg)

- **Default** — the classic GitStream interface with all color themes
- **Fjord** — frosted panel islands over a misty fjord, icy teal accent
- **Graphite** — dense graphite interface: hairline dividers, blue accent, monospaced SHAs and tinted ref chips
- **Focus** — minimal chrome: icon rail with a slide-out navigator (**Ctrl+B**), diff as a bottom sheet, command palette (**Ctrl+P**) for actions, branches, commits and files

### Interface
- Toolbar with **Repository▾**, **Local▾**, **Branch▾** dropdown menus and color-coded Pull/Fetch (greenish) / Push (reddish) buttons in the center
- **Git output** window — timestamped log of executed git commands and their errors
- **Settings**, **Stats**, and **File Compare** (diff any two revisions of a file) dialogs
- Branch creator tooltip when the local Git reflog records the creation
- Binary-file and image preview in the diff panel
- **Multiple light and dark color themes** (Default skin) — System (follows the OS), Dark+ (VSCode), Light, Material / Material Light, SmartGit, Catppuccin Mocha / Latte, Solarized Light, GitHub Dark / Light, Dracula, Sublime (Monokai Pro)
- Draggable modal dialogs
- Resizable panels
- Status bar: current branch, ahead/behind, operation progress
- Non-blocking toast notifications in the bottom-right corner (pull results, sync problems, conflicts, updates), each mirrored in Git output
- **Automatic updates** — new releases are checked at startup and every 6 hours and downloaded in the background with SHA-256 verification. AppImage swaps itself in place (no password) and starts the new version on restart; `.deb` / `.rpm` offer one-click install via the system password prompt (`pkexec`). Other platforms get a notification with a link to the release
- AppImage desktop integration: menu entry and icon are created automatically, so the window can be pinned to the taskbar
- Git, hooks and other external programs run with your login-shell `PATH` (nvm, volta, `~/.local/bin`), even when GitStream is started from the desktop menu
- i18n: Russian / English

## Tech stack

- **Frontend:** Vue 3 (Composition API) + TypeScript + Vite
- **Backend:** Tauri 2 (Rust)
- **Git:** git CLI under the hood, `--porcelain` / `--format` parsing

## Download

Open **Assets** on the latest published release to choose an installer for your platform. [Latest release](https://github.com/avv7bc/gitstream/releases/latest) · [All releases](https://github.com/avv7bc/gitstream/releases)

| Platform | Installer formats |
|----------|-------------------|
| Linux | `.deb`, `.rpm`, `.AppImage` |
| macOS | `.dmg` |
| Windows | `.msi`, `.exe` |

### Linux: AppImage (recommended)

AppImage updates itself without an administrator password. Put the file in a folder you own and run it once — GitStream adds itself to the application menu:

```bash
mkdir -p ~/appimage
mv ~/Downloads/GitStream_*_amd64.AppImage ~/appimage/
chmod +x ~/appimage/GitStream_*_amd64.AppImage
~/appimage/GitStream_*_amd64.AppImage
```

The AppImage targets Ubuntu 24.04 / Linux Mint 22 and newer (it bundles the same WebKitGTK as these systems, so text renders identically). On older distributions use the `.deb` / `.rpm` package.

Install FUSE 2 if the AppImage does not start: `sudo apt install libfuse2t64`.

The features above describe the `v1.2.0` source. To build that version, check out the tag before installing dependencies. [v1.2.0 source](https://github.com/avv7bc/gitstream/tree/v1.2.0)

### macOS first launch

If macOS reports that it cannot verify the developer of a build you downloaded from GitHub Releases, see Apple's instructions for opening a trusted app. [Apple Support](https://support.apple.com/en-us/102445)

## Getting started

### Prerequisites

- **Git** — must be in `PATH` (GitStream calls `git` directly)
- **Node.js** 20+ and **npm**
- **Rust toolchain** — install via [rustup.rs](https://rustup.rs/)
- **Tauri system dependencies** for your platform. [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)

### Quick start (automatic)

The included `start.sh` script checks all dependencies, installs missing ones (Rust via rustup, system packages via the system package manager), and launches the app:

```bash
./start.sh          # development mode
./start.sh build    # production build
```

Supports apt, dnf, pacman, zypper, and macOS. Asks for confirmation before each installation step.

### Manual setup

```bash
git clone https://github.com/avv7bc/gitstream.git
cd gitstream
npm ci
```

### Development mode

Starts the Vite dev server and Tauri with hot reload:

```bash
npm run tauri dev
```

On Linux, `npm run tauri:dev` starts the app with the WebKit DMA-BUF renderer disabled.

The first run is slow — Rust compiles all dependencies. Subsequent runs are fast.

For a mail demo in browser development mode, use `?mockMail=1&lang=ru&theme=dracula`. The two sample accounts are entirely simulated. Use only dummy credentials in browser development mode.

To work on the UI without Tauri, run `npm run dev` and open http://localhost:1420 in a browser: in dev mode outside Tauri a mock backend with a sample repository is installed (`src/dev/`, never included in production builds). `?skin=<id>&variant=<light|dark>` and `?preset=<name>` select a skin and a scripted state; `scripts/skin-shot.sh` takes headless Chrome screenshots of them.

### Production build

Builds an optimized bundle and a native installer for the current platform:

```bash
npm run tauri build
```

Installers are written under `src-tauri/target/release/bundle/`.

- **Linux:** `src-tauri/target/release/bundle/{deb,rpm,appimage}/`
- **macOS:** `src-tauri/target/release/bundle/{dmg,macos}/`
- **Windows:** `src-tauri/target/release/bundle/{msi,nsis}/`

### First run

1. Open the app — you'll see an empty repository manager on the left
2. Right-click in the `Repositories` panel → `Add Repository` → select a local Git repository path
3. Double-click a repository to switch to it

### Useful commands

```bash
npm run dev          # Vite only (no Tauri, for UI debugging)
npm run build        # type-check + build frontend
npm test             # run frontend unit tests (Vitest)
npx vue-tsc --noEmit # TypeScript check without building
```

## License

[MIT](LICENSE)
