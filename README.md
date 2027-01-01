# GitStream

GitStream is a desktop Git client for Linux, macOS, and Windows. Group repositories by project, follow branches and tags in the commit graph, and review changes side by side. Stage individual lines, resolve conflicts, and sync with your remote from the same window.

[Download an installer](https://github.com/avv7bc/gitstream/releases/latest) · [Build from source](#getting-started)

![GitStream showing the commit graph, changed files, and a side-by-side diff of package-lock.json](docs/screenshot.png)

*GitStream v2.0.4 with the [Graphite skin](#skins) in dark mode.* Select a commit in the graph to see its changed files on the right. Select a file to compare revisions below.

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
- Search all reachable commits by message, author, email, SHA, date, or ref name. Enter a Git revision such as `HEAD~20` to jump directly to it.
- Opening a repository starts a background SQLite index in the app cache (`history-v1`). It stores commit metadata and messages across restarts, including commits reachable only from tags or remote branches. Queries of three or more characters use trigrams. Shorter queries scan the cached text. A text search waits for the initial build. Exact Git revisions work immediately.
- Subsequent updates index newly reachable commits, remove unreachable ones and refresh moved labels. A change to shallow history, replacement objects or missing previous tips can require a rebuild. The first launch after upgrading the index format also rebuilds it.
- Search returns 100 matches per page. The graph keeps up to five 500-commit pages in the UI and reads earlier pages from the snapshot on disk. Inactive windows in the tray stop polling. An idle open window checks for changes every 10 seconds.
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
- **Fetch**, **Fetch all**, background fetches, and **Pull** clear stale tracking branches when branches disappear from the server. GitStream only enables automatic pruning when all selected fetch mappings point from branches to their remote-tracking refs. With custom mappings, **Fetch (prune)** and **Fetch all (prune)** can also remove other mapped refs, including local tags.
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

### Repository manager
- Organize repositories and mailboxes into folders in **Sources**. Files on disk stay in place.
- Drag folders, repositories and mailboxes into your preferred order. Drop on a folder to nest items or below the list to move them to the top level. The order survives restarts and renaming.
- Click a repository to switch to it
- **Open / init** — add an existing repository or initialize a new one in an empty/non-Git folder (`git init`)
- **Clone** — clone a remote repository by URL into a chosen directory, with live progress
- Use the context menu to add or clone a repository, add a mail account or create a folder.

### Mail
- Choose **+ → Add Mail Account** in **Sources**, or right-click a folder and choose **Add Mail Account**. Use Google sign-in or an app password for Gmail, choose an iCloud, Yandex, Mail.ru or Fastmail preset, or enter your IMAP/SMTP settings.
- Click a mailbox in **Sources** to open it. Drag it between folders or reorder it alongside repositories. The toolbar selector switches between individual mailboxes and **All inboxes**. Click a repository to return to Git.
- When GitStream is minimized or in the background, system notifications show only the number of new messages. On supported desktops the app icon shows the total number of unread inbox messages across all accounts. The badge disappears at zero.
- **Settings → Mail** controls automatic checking, notifications, reading delay, conversation grouping, message format, list density and remote images. The default check interval is five minutes. Each mailbox can override the interval, startup and background checks, and sync period. Turning off automatic checking globally pauses scheduled mailbox checks. **Get Mail** remains available.
- **Get Mail**, **F5** or **Alt+PageDown** checks the selected inboxes and the open folder for changes. Right-click a folder to refresh it, change its background schedule or run **Resync folder**. Sent and Drafts are checked every 30 and 15 minutes respectively and after sending or saving. Other folders are checked on open unless background checks are enabled. Open folders are checked every five minutes or sooner if configured.
- GitStream keeps a local SQLite cache and syncs changes using IMAP UIDs, CONDSTORE and QRESYNC when available. It refreshes the folder list hourly and checks each active folder in full every 24 hours by default. Servers without CONDSTORE get a separate flag check every 30 minutes. Enable **IMAP IDLE** for immediate inbox updates. Scheduled checks continue during disconnects.
- **Settings → Mail** also controls the full check interval and offline downloads. The 512 MB default limit covers cached message bodies across all accounts. Headers and previews remain after older bodies are evicted. Offline downloads store whole messages up to 8 MB, with an option to include messages with attachments. Larger messages require a connection.
- Existing mailboxes start at the top level. Deleting a folder in **Sources** returns its mailboxes there. Use **Remove account** to disconnect an account and clear its local data.
- To empty a folder, right-click it and choose **Empty folder**. Messages move to Trash; emptying Trash deletes them forever. Only downloaded messages are affected, so mail older than the sync period stays on the server. To delete only what the current search or filters show, press **Ctrl+A** or tick the checkbox next to search, then **Del**.
- **Search** covers headers and snippets, plus the full text and attachment names of messages downloaded locally. Combine terms with `from:anna has:attachment` or use `filename:pdf after:2026-01-01 before:2026-02-01`. A matching conversation opens at the matching message. Clearing the search keeps the current mailbox.
- **Reading** keeps the context panel collapsed when there are no related conversations or the window is too narrow. The paperclip in the toolbar above the subject lists attachments across the conversation. Click a file to preview PDF, image, text or patch content. The download button saves a copy. Review the path, branch and working tree status before applying a patch with `git am`.
- **Selection and deletion** work in the open folder. Click the avatar or Ctrl/Cmd-click a row to select individual conversations. Shift-click selects a range. The selection bar shows both conversation and message counts. The menu on a single message moves only that message. Use **Undo** in the status bar within seven seconds of a reversible move. Deleting from Trash requires confirmation.
- Open **Mail tools** next to search to save a smart folder, manage rules, reminders and the Outbox. The first matching rule runs on new inbox mail in its mailbox. Existing messages are used for previews. A reminder can hide a conversation from the inbox until the due time or clear when a linked reply arrives.
- **Templates** save reusable plain text and a subject. Use double braces around fields such as `{{name}}` to fill them when inserting. Drafts preserve Bcc and attachments. Forwarding includes files, which you can remove before sending. The combined attachment limit is 25 MB.
- **Undo send** is available for ten seconds in the status bar. **Send later** uses local time. Queued messages and copies of their attachments are stored in the local SQLite database. If another editor is open, undo leaves the first message in **Outbox** for later editing. Scheduled deliveries and reminders run while GitStream is running and resume after sleep or restart. After an interrupted or failed delivery, check **Sent** before manually retrying from **Outbox**.
- **Privacy** — passwords and Google refresh tokens stay in the system keyring, and GitStream sanitizes message HTML. Remote images load automatically by default, which may tell senders you opened a message. Saved preferences are preserved on upgrade. Choose **Settings → Mail → Remote images → On request** to show images once or allow them for specific senders. You can revoke sender permissions there. Linked images include a text fallback.
- Outlook and Microsoft 365 require Microsoft sign-in, which is currently unavailable.

#### Google sign-in for Gmail

Choose **Sources → + → Add Mail Account**, then **Gmail → Next → Sign in with Google**. For an existing Gmail mailbox, right-click it and choose **Account Settings → Sign in with Google**. Select the same address to retain the local cache.

GitStream includes a Google Desktop app client ID. Sign-in requires the matching client secret for both code exchange and token refresh. If the configuration is incomplete, the dialog offers to import your own client before opening the browser.

1. Configure the consent screen in [Google Auth Platform](https://console.cloud.google.com/auth/overview). Add the Gmail address under **Audience → Test users** for an external app in testing.
2. Allow the restricted scope `https://mail.google.com/` under **Data Access**. Gmail IMAP and SMTP require full mailbox access. GitStream also requests `openid email` to identify the selected account.
3. Create a [Desktop app OAuth client](https://console.cloud.google.com/auth/clients), download the JSON, then select **Choose client JSON** in GitStream. Keep the file outside the repository. After successful authorization GitStream remembers the client in the system keyring.
4. Approve access in the system browser. Google redirects to a temporary address on `127.0.0.1` so GitStream can receive the response. Setup continues automatically. If the tab stays open, you can close it. The wizard checks IMAP and SMTP before adding the mailbox.

To override the client, set `GITSTREAM_GOOGLE_CLIENT_ID` and `GITSTREAM_GOOGLE_CLIENT_SECRET` together at runtime or when compiling Rust. Runtime settings take priority, followed by imported clients and then build defaults. Official releases require the `GITSTREAM_GOOGLE_CLIENT_SECRET` GitHub Actions secret for the built-in ID. Desktop client credentials embedded in a binary are extractable. Use only a Desktop app client. External apps in testing normally require renewed authorization after seven days.

Google shows an [unverified app warning](https://support.google.com/cloud/answer/7454865) when the public OAuth project lacks approval for the requested Gmail access. See the [verification checklist and demo script](docs/google-oauth-verification.md).

Removing the mailbox clears local data. To revoke access at Google, visit [Google Account connections](https://myaccount.google.com/connections).

### SQL sources

Use **+ → Add SQL source** in the Sources tree. PostgreSQL, ClickHouse and SQLite connections can share folders with Git repositories and mail accounts. Selecting a database opens SQL Manager with its schemas, tables, SQL editor and results. Run the full editor or the selected SQL with Ctrl+Enter (⌘+Enter on macOS). Double-click a table or choose **Open** from its context menu to preview up to 100 rows per page. Use **Tabs → History** to revisit queries. For large schemas, use **Load more objects** to browse the next 1,000 catalog entries. Refresh reloads the catalog and the selected table’s columns. CSV export includes all filtered rows across result pages in the displayed order.

Drag any SQL tab to a pane edge to split it, to the centre to group it, or onto the tab strip to reorder it. You can also move tabs to the database sidebar, right-click a tab for layout commands, or drag a divider to resize panes. **Tabs** reopens individual panels and resets the layout. Ctrl+Shift+T (⌘+Shift+T on macOS) reopens the last closed tab. Each connection remembers its layout. Unsaved queries and results are kept in memory for the current session only.

- **Save** stores the settings without opening a connection, even after a failed test. Select the saved source to connect. After editing the active source, click **Connect** to use the new settings.
- **Test SSH** checks authentication with just the SSH fields. **Test database** checks the database itself, through SSH when enabled. Both checks are optional.
- **PostgreSQL** uses the database's native protocol. **ClickHouse** uses HTTP or HTTPS. Set the database host, port, name and user in Database settings. The system keychain can store the database password when requested.
- The **SSH** tab works with OpenSSH Agent, a private key or password authentication. With PostgreSQL and ClickHouse, the database address must be reachable from the SSH host. GitStream uses the same SSH credential and host confirmation dialogs as Git.
- For an active SSH source, SQL Manager checks the connection after 15 seconds of inactivity. A background check times out after 6 seconds. If the connection drops, the editor stays open and GitStream reports the interruption and recovery. It retries the connection after 1, 2 and 4 seconds without replaying your SQL. Use **Connect** if a password or key confirmation is needed. Check for pending changes before resubmitting an interrupted statement.
- **ClickHouse over SSH** reuses an idle HTTP connection for consecutive queries. On Linux and macOS, GitStream runs the no-op command `true` once when starting a shared OpenSSH connection to reduce latency for small responses. Select **Port forwarding only** in the SSH tab to skip this step, especially if your SSH account has a forced command. Servers that reject sessions can still forward ports.
- **SQLite** allows writes when file permissions permit. To create a database, enable **Create database if missing** and choose a file in an existing folder. **Test database** or opening the saved source creates the file if needed. Existing data is preserved. For a remote file, enable SSH and enter the path on the remote host. The remote host needs Python 3 with the standard sqlite3 module. Queries run beside the database file.
- New PostgreSQL and ClickHouse sources open in read-only mode. SQL Manager runs a statement per request and displays up to 1,000 result rows. Open **Tabs → History** to revisit queries from the current session. Use **Save .sql** to keep a query on disk.

#### Working with database objects

- On a writable connection, use **+** in **Database objects** or next to a schema to open the designer. Select an object and choose **Actions** to edit it. Check the SQL preview and use **Apply** to execute one statement, or **Open in SQL** to edit it in a new tab. Dropping an object or column and truncating a table require typing its name in the designer.
- PostgreSQL 11+ lists empty schemas, tables, views, materialized views, routines by signature, indexes, triggers, sequences and user-defined types. Select a function or procedure and choose **Source → Open in SQL** to edit its reconstructed definition. Viewing the definition never calls the routine. Use **Privileges** to inspect table grants. **Actions** includes granting and revoking a privilege.
- ClickHouse groups tables by database and shows SQL user-defined functions. The table designer uses MergeTree and the selected sort key. SQLite uses the selected file and supports native table and column changes. Availability of individual operations depends on the server version, permissions and table engine.
- Double-click a table or right-click and choose **Open** for a 100-row preview. On writable connections, **Edit** opens the column editor and **Delete** requires confirming the table name before dropping it. Use **Insert row** or **Import CSV** in the preview. CSV input uses UTF-8, commas and a header with exact column names. Empty fields import as empty strings. Both the file and generated statement must fit 1 MiB. For PostgreSQL and SQLite, row editing and deletion require the full primary key and original row values. Rows with truncated fields or binary placeholders are excluded. ClickHouse sorting keys do not establish uniqueness.
- **Relationships** shows foreign keys on PostgreSQL and SQLite. **JOIN** opens a query in a new tab. **Compare columns** compares two relations on this connection. Matching names and types enable a query for distinct rows found on just one side. It ignores duplicate counts. **Explain** builds a plan for the selected SQL or current editor. **Tools** offers engine-specific diagnostics.

#### Database tools

- **Format SQL** preserves named parameters such as `:customer_id`. Run opens input fields for text, number, boolean and NULL values. Completion suggests columns of referenced tables and aliases. The editor can jump to a position reported by PostgreSQL, ClickHouse or local SQLite.
- **Schema relationships** draws foreign keys in PostgreSQL and SQLite and builds queries with multiple joins, grouping and aggregates. The row action opens a query for related values. **Query profiling** shows a plan tree and compares runs. Confirm actual execution before collecting timings.
- **Compare and synchronize** compares table rows or whole schemas across configured connections. Keyed row changes can be reviewed and selected for application. Duplicate keys are listed for review. Syntax and available schema changes depend on the target engine.
- **Data transfer wizard** maps file columns, supports CSV delimiters and character sets, and imports JSON or the first XLSX sheet. CSV import reads batches and full CSV export streams to a file. JSON/XLSX exports are bounded to 100,000 rows and 32 MiB of client data. ClickHouse writes apply sequentially.
- **Backup / Restore** uses the installed `pg_dump` and `pg_restore` clients for PostgreSQL, the SQLite Online Backup API for SQLite, and a configured `Disk` destination on the ClickHouse server. Restore chooses a new database or file. PostgreSQL restores data and schema in one transaction. Native client tools need a compatible PostgreSQL version. For TLS with `pg_dump`, configure libpq certificate trust on the client.
- **Routine editor** compares the current PL/pgSQL source and draft and lists catalog dependencies. The debugger needs `pldbgapi` and `plugin_debugger` on the server. Select a target process and set a breakpoint before running the routine in that session. Routine signature changes can be reviewed in a SQL tab.
- **Users and access** manages PostgreSQL roles, memberships, grants and RLS. **Monitoring** shows active queries, PostgreSQL blocking chains and a confirmed cancel action. **Partitions** and **Mutations** expose ClickHouse server operations with SQL previews. **Rebuild table** previews an atomic SQLite table migration and checks data and references before committing. **Maintenance** includes SQLite journal mode, integrity checks, file statistics and VACUUM.

### Keyboard shortcuts
- **Ctrl+K** — focus the commit message in Staging and GitComet, or open the commit dialog in other skins
- **Ctrl+T** — stage selected files
- **Shift+Ctrl+T** — unstage selected files
- **Ctrl+M** — merge branch
- **Ctrl+D** — rebase branch
- **Ctrl+G** — checkout the selected remote branch
- **Alt+Page Down** — open Pull in Git or check the selected mailboxes for new messages
- **Alt+Page Up** — push in Git or start a new message in mail
- **F5** — fetch from the current repository’s default remote in Git or check the selected mailboxes in mail
- **F7** — create branch
- **Shift+F7** — create tag
- **Ctrl+A** — select all files in the file panel
- **Alt+O / Ctrl+O** — toggle the Git output window
- **Alt+P** — toggle the parameters panel (layout-independent)
- **Ctrl+P** — command palette in Focus and GitComet, settings in other skins
- **Ctrl+B** — show/hide the navigator in Focus and GitComet
- **Esc** — close only the topmost dialog/window
- In mail: **J / K** — next / previous conversation, **R** — reply, **C** — new message, **E** — archive, **Ctrl+A** — select all conversations, **Del** — delete, **/** — search, **Ctrl+Enter** — send

### Skins
Skins change the whole look of the app — palette, fonts, panel shapes and the panel layout. In **Settings → Appearance**, pick a skin and set **Color Theme** to Light, Dark or Follow OS. Default offers additional color themes in the same menu.

<p>
  <img src="src/skins/previews/default.webp" width="19%" alt="Default" />
  <img src="src/skins/previews/graphite.webp" width="19%" alt="Graphite" />
  <img src="src/skins/previews/staging.webp" width="19%" alt="Staging" />
  <img src="src/skins/previews/gitcomet.webp" width="19%" alt="GitComet" />
  <img src="src/skins/previews/focus.webp" width="19%" alt="Focus" />
</p>

- **Default** — the classic GitStream interface with all color themes
- **Graphite** — dense graphite interface: hairline dividers, blue accent, monospaced SHAs and tinted ref chips
- **Staging** — separate unstaged and staged files with an inline commit form
- **GitComet** — a branch and file navigator, color-coded history and inline staging. Use **Sources** in the toolbar to switch between repositories, mail accounts and databases. The toolbar switches between history, split view and full-height diff. Select a file to reveal its diff. **Ctrl+Shift+B** toggles the right pane. **Ctrl+Enter** in the message field commits the index. **Ctrl+Alt+Enter** opens the full commit dialog. **Ctrl+,** opens settings.
- **Focus** — minimal chrome: icon rail with a slide-out navigator (**Ctrl+B**), diff as a bottom sheet, command palette (**Ctrl+P**) for actions, branches, commits and files

### System tray

Closing the main window hides GitStream in the system tray by default. Click the icon or launch GitStream again to restore the window. The minimize button still sends the window to the taskbar. To exit on close, turn off **Settings → Appearance → Minimize to the system tray on close**. If the desktop has no supported tray, closing the window exits GitStream.

The tray icon shows the total unread inbox count. Right-click it to open GitStream, check all mail accounts, or quit. Scheduled mail checks, notifications and background Fetch continue according to your settings. GitStream pauses the one-second repository refresh until you reopen the window.

### Interface
- Toolbar with **Repository**, **Local**, and **Branch** menus and quick access to **Fetch**, **Pull**, and **Push**
- **Git output** window — timestamped log of executed git commands and their errors
- **Settings**, **Stats**, and **File Compare** (diff any two revisions of a file) dialogs
- Branch creator tooltip when the local Git reflog records the creation
- Binary-file and image preview in the diff panel
- **Multiple light and dark color themes** (Default skin) — System (follows the OS), Dark+ (VSCode), Light, Material / Material Light, SmartGit, Catppuccin Mocha / Latte, Solarized Light, GitHub Dark / Light, Dracula, Sublime (Monokai Pro)
- Draggable modal dialogs
- Resizable panels
- Status bar: current branch, ahead/behind, operation progress
- Non-blocking toast notifications in the bottom-right corner (pull results, sync problems, conflicts), each mirrored in Git output
- **Updates** — GitStream checks GitHub Releases at startup and every 6 hours. A notification stays in the bottom-right corner until you close it or update. Closing it hides that version. **Settings → Updates** lets you check manually, restore the notification and read the release notes.
- Click **Update** to start the download and see progress in the same notification. On Linux x86-64, GitStream verifies the size and SHA-256 during download and again before installation, then restarts automatically. AppImage updates need no password. Installing a `.deb` or `.rpm` may prompt for a system password. Other installations open the release page for a manual download.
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

The default branch is `master`. To build a specific release, check out its tag (for example, `git checkout v2.0.4`) after `cd gitstream` and before `npm ci`.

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
3. Click a repository to switch to it

### Useful commands

```bash
npm run dev          # Vite only (no Tauri, for UI debugging)
npm run build        # type-check + build frontend
npm test             # run frontend unit tests (Vitest)
npx vue-tsc --noEmit # TypeScript check without building
```

## License

[MIT](LICENSE)

The [Git logo](https://git-scm.com/community/logos) by [Jason Long](https://bsky.app/profile/jasonlong.me) is licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). GitStream scales the logo to the icon grid and uses the current theme color.
