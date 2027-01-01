// Dev-мок Tauri: фикстуры «реалистичного» репозитория gitstream.
// ВАЖНО: модуль не должен иметь побочных эффектов на верхнем уровне (только
// const-литералы и function-декларации) — тогда prod-сборка его вырезает.
import type { CommitInfo, FileDiff, DiffHunk, DiffLine, GraphLine, RefLabel } from "@/types";

export const MOCK_ROOT = "/home/dev/projects";
export const GITSTREAM_PATH = "/home/dev/projects/gitstream";

/** Детерминированный «SHA»: 40 hex-символов из строки-ключа. */
export function fakeOid(key: string): string {
  let out = "";
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let round = 0; out.length < 40; round++) {
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i) + round * 131;
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + h1), 0x5bd1e995) >>> 0;
    }
    out += h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  }
  return out.slice(0, 40);
}

interface Author { name: string; email: string }

const AUTHORS: Record<string, Author> = {
  av: { name: "Alex Voronin", email: "alex.voronin@example.dev" },
  mk: { name: "Maria Kuznetsova", email: "maria.k@example.dev" },
  do: { name: "Dmitry Orlov", email: "d.orlov@example.dev" },
  ip: { name: "Ilya Petrov", email: "ilya.petrov@example.dev" },
};

/** Спецификация коммита: id — ключ, p — ключи родителей, d — дата ISO, r — %D-строка git log. */
interface CommitSpec {
  id: string;
  p: string[];
  a: keyof typeof AUTHORS;
  d: string;
  m: string;
  r?: string;
}

// Порядок — как у `git log --topo-order` (новейшие первыми).
const GITSTREAM_SPECS: CommitSpec[] = [
  { id: "s1", p: ["s2"], a: "av", d: "2026-12-15T09:41:38+03:00", r: "HEAD -> main", m: "docs: add five interactive UI skin mockups\n\nStatic HTML mockups for Fjord, Graphite, Riverline, Workbench and Focus skins." },
  { id: "s2", p: ["c3"], a: "av", d: "2026-12-14T18:20:11+03:00", m: "feat(skins): skin registry and layout switcher\n\nEach skin declares its layout (classic / workbench / riverline / focus) and light/dark variants." },
  { id: "g1", p: ["g2"], a: "mk", d: "2026-12-13T16:02:45+03:00", r: "origin/feature/v2-graphite", m: "feat(v2): graphite toolbar with split action buttons" },
  { id: "g2", p: ["g3"], a: "mk", d: "2026-12-13T11:40:09+03:00", m: "feat(v2): compact 22px commit rows" },
  { id: "g3", p: ["g4"], a: "do", d: "2026-12-12T21:15:52+03:00", m: "feat(v2): graphite palette tokens" },
  { id: "g4", p: ["c9"], a: "mk", d: "2026-12-12T19:03:27+03:00", m: "chore(v2): scaffold graphite layout" },
  { id: "c3", p: ["c4"], a: "av", d: "2026-12-12T17:54:36+03:00", r: "tag: v1.3.4, origin/main, origin/HEAD", m: "chore: bump version to 1.3.4" },
  { id: "f1", p: ["f2"], a: "ip", d: "2026-12-12T16:30:14+03:00", r: "origin/feature/sync-assistant, feature/sync-assistant", m: "feat(sync): one-click remedies in SyncToast" },
  { id: "f2", p: ["c5"], a: "ip", d: "2026-12-12T15:12:40+03:00", m: "feat(sync): diagnose diverged branches (diagnose.rs)" },
  { id: "c4", p: ["c5"], a: "av", d: "2026-12-12T14:41:02+03:00", m: "fix: confirm deletion of branches with linked worktrees" },
  { id: "c5", p: ["c6"], a: "av", d: "2026-12-12T13:55:03+03:00", r: "tag: v1.3.3", m: "chore: bump version to 1.3.3" },
  { id: "c6", p: ["c7"], a: "do", d: "2026-12-12T13:00:22+03:00", m: "fix: use a standard merge subject for pull" },
  { id: "c7", p: ["c8"], a: "av", d: "2026-12-12T12:17:50+03:00", r: "tag: v1.3.2, docs/update-readme", m: "fix: match the deb desktop entry so the AppImage has one taskbar icon" },
  { id: "c8", p: ["c9"], a: "av", d: "2026-12-12T11:52:58+03:00", r: "tag: v1.3.1", m: "fix: render AppImage text like the system and keep tests out of real menus" },
  { id: "c9", p: ["c10"], a: "av", d: "2026-12-12T11:23:05+03:00", r: "tag: v1.3.0", m: "feat: automatic updates and AppImage desktop integration" },
  { id: "c10", p: ["c11"], a: "do", d: "2026-12-12T10:38:38+03:00", r: "tag: v1.2.4", m: "fix(ci): allow many IPC arguments on do_fetch for clippy" },
  { id: "c11", p: ["mg"], a: "av", d: "2026-12-12T10:36:18+03:00", r: "tag: v1.2.3", m: "fix: let Git hooks find node when GitStream is launched from the desktop" },
  { id: "mg", p: ["c12", "t1"], a: "av", d: "2026-12-12T10:31:44+03:00", m: "Merge branch 'feature/toasts'\n\nNon-modal toasts in the bottom-right corner." },
  { id: "c12", p: ["c13"], a: "av", d: "2026-12-12T10:29:59+03:00", r: "tag: v1.2.2", m: "chore: bump version to 1.2.2" },
  { id: "t1", p: ["t2"], a: "mk", d: "2026-12-12T09:58:31+03:00", m: "feat(ui): show notices as toasts in the bottom-right corner" },
  { id: "t2", p: ["t3"], a: "mk", d: "2026-12-12T09:21:07+03:00", m: "feat(ui): ToastCard with auto-dismiss timer" },
  { id: "t3", p: ["c13"], a: "mk", d: "2026-12-11T20:12:56+03:00", m: "refactor: route notices through useToast" },
  { id: "c13", p: ["c14"], a: "av", d: "2026-12-11T19:23:30+03:00", r: "tag: v1.2.1", m: "chore: bump version to 1.2.1" },
  { id: "c14", p: ["c15"], a: "av", d: "2026-12-11T19:23:07+03:00", m: "fix(ui): show GitStream notices in modal dialogs" },
  { id: "c15", p: ["c16"], a: "mk", d: "2026-12-11T18:51:17+03:00", m: "docs: refresh README for GitStream 1.2.0" },
  { id: "c16", p: ["c17"], a: "av", d: "2026-12-11T18:45:57+03:00", r: "tag: v1.2.0", m: "chore: bump version to 1.2.0" },
  { id: "c17", p: ["c18"], a: "av", d: "2026-12-11T18:41:15+03:00", m: "feat: add safe pull and Git workflow recovery" },
  { id: "c18", p: ["c19"], a: "ip", d: "2026-12-11T17:05:09+03:00", m: "fix(branches): show creators from local reflogs" },
  { id: "c19", p: ["c20"], a: "av", d: "2026-11-15T19:46:46+03:00", r: "tag: v1.1.36", m: "chore: bump version to 1.1.36" },
  { id: "c20", p: ["c21"], a: "do", d: "2026-11-15T19:39:34+03:00", m: "feat(stats): add two-week period as default" },
  { id: "c21", p: ["c22"], a: "mk", d: "2026-10-12T16:24:27+03:00", m: "docs(design): offline copy of the redesign mockups" },
  { id: "c22", p: ["c23"], a: "av", d: "2026-10-11T16:11:23+03:00", m: "docs: Git client comparison report and research notes" },
  { id: "c23", p: ["c24"], a: "av", d: "2026-10-11T16:10:23+03:00", m: "chore: drop Flatpak; redesign spec and v2 roadmap" },
  { id: "c24", p: ["c25"], a: "ip", d: "2026-09-23T10:23:14+03:00", r: "tag: v1.1.33", m: "fix(repos): branch label refreshes when switching repositories" },
  { id: "c25", p: ["c26"], a: "av", d: "2026-09-22T16:08:32+03:00", r: "tag: v1.1.32", m: "fix: stabilize repository lifecycle and detached HEAD operations" },
  { id: "c26", p: ["c27"], a: "do", d: "2026-09-09T12:30:08+03:00", r: "tag: v1.1.31", m: "fix(pull): pull updates every remote branch, not only the pulled one" },
  { id: "c27", p: ["c28"], a: "av", d: "2026-07-22T21:43:20+03:00", r: "tag: v1.1.30", m: "fix(log): readable Git output with preserved line breaks" },
  { id: "c28", p: ["c29"], a: "ip", d: "2026-07-17T15:15:35+03:00", r: "tag: v1.1.29", m: "fix(log): Cyrillic paths in pull/push/fetch/clone output" },
  { id: "c29", p: ["c30"], a: "av", d: "2026-07-13T18:05:24+03:00", m: "fix(ci): clippy warnings in app_log.rs" },
  { id: "c30", p: ["c31"], a: "av", d: "2026-07-13T17:51:11+03:00", r: "tag: v1.1.27", m: "fix(log): clean hook and progress output in Git output" },
  { id: "c31", p: ["c32"], a: "do", d: "2026-07-06T10:16:58+03:00", r: "tag: v1.1.26", m: "fix(graph): clean graph without foreign remote branches" },
  { id: "c32", p: ["c33"], a: "av", d: "2026-07-06T09:51:45+03:00", r: "tag: v1.1.24", m: "fix(graph): connected remote branches stay visible after fetch" },
  { id: "c33", p: ["c34"], a: "mk", d: "2026-07-04T12:17:02+03:00", m: "feat(flatpak): manifest and metadata for Flathub" },
  { id: "c34", p: ["c35"], a: "av", d: "2026-07-03T18:59:52+03:00", r: "tag: v1.1.23", m: "fix(settings): 15/25 s timeout values are saved" },
  { id: "c35", p: ["c36"], a: "av", d: "2026-07-03T16:36:40+03:00", r: "tag: v1.1.22", m: "feat(toolbar): Fetch → Pull → Push order with equal widths" },
  { id: "c36", p: ["c37"], a: "do", d: "2026-07-03T16:17:10+03:00", r: "tag: v1.1.21", m: "fix(network): spinner no longer hangs after a timeout" },
  { id: "c37", p: ["c38"], a: "av", d: "2026-07-03T13:58:17+03:00", r: "tag: v1.1.19", m: "feat(tags): network indicator while checking tags on the remote" },
  { id: "c38", p: ["c39"], a: "ip", d: "2026-07-03T13:49:56+03:00", r: "tag: v1.1.18", m: "feat(graph): lane limit in the commit graph" },
  { id: "c39", p: ["c40"], a: "av", d: "2026-07-02T20:54:25+03:00", r: "tag: v1.1.15", m: "feat(ui): readable light theme" },
  { id: "c40", p: ["c41"], a: "mk", d: "2026-07-02T20:45:55+03:00", r: "tag: v1.1.11", m: "feat(ui): bottom panel with CHANGES / GIT OUTPUT tabs" },
  { id: "c41", p: ["c42"], a: "av", d: "2026-06-28T11:53:37+03:00", r: "tag: v1.1.7", m: "feat(repos): auto-pull after adding an existing repository" },
  { id: "c42", p: ["c43"], a: "av", d: "2026-06-26T10:38:20+03:00", r: "tag: v1.1.0", m: "feat(sync): Sync Assistant — recognise push rejects and fix them in one click" },
  { id: "c43", p: ["c44"], a: "do", d: "2026-06-15T21:01:57+03:00", r: "tag: v1.0.15", m: "feat(quit): Alt+F4 closes the top modal instead of the app" },
  { id: "c44", p: [], a: "av", d: "2026-03-02T11:12:00+03:00", r: "tag: v0.1.0", m: "chore: initial Tauri 2 + Vue 3 scaffold" },
];

const SMALL_REPO_SUBJECTS: Record<string, string[]> = {
  "tauri-plugins": [
    "feat(window-state): restore maximized state on Wayland",
    "fix(clipboard): handle empty image payloads",
    "chore: bump tauri to 2.4",
    "feat(notification): action buttons on Linux",
    "docs: plugin authoring guide",
    "ci: cache cargo registry",
    "fix(fs): scope check for symlinks",
    "chore: initial import",
  ],
  "infra-ansible": [
    "feat(nginx): http3 for the docs host",
    "fix(backup): rotate restic snapshots weekly",
    "chore: pin community.general 9.2",
    "feat(monitoring): node exporter role",
    "chore: initial playbooks",
  ],
  dotfiles: [
    "zsh: lazy-load nvm",
    "nvim: switch to lazy.nvim",
    "git: default branch main, rebase on pull",
    "kitty: Catppuccin Mocha",
    "initial dotfiles",
  ],
  notes: [
    "weekly: 2026-W50",
    "reading: Designing Data-Intensive Applications ch. 7",
    "ideas: GitStream v2 layout sketches",
    "weekly: 2026-W49",
    "init",
  ],
};

export interface MockRepoDef {
  name: string;
  path: string;
  branch: string;
  rich: boolean;
}

export const MOCK_REPOS: MockRepoDef[] = [
  { name: "gitstream", path: GITSTREAM_PATH, branch: "main", rich: true },
  { name: "tauri-plugins", path: `${MOCK_ROOT}/tauri-plugins`, branch: "v2", rich: false },
  { name: "infra-ansible", path: `${MOCK_ROOT}/infra-ansible`, branch: "master", rich: false },
  { name: "dotfiles", path: `/home/dev/dotfiles`, branch: "main", rich: false },
  { name: "notes", path: `/home/dev/notes`, branch: "main", rich: false },
];

/** Дерево репозиториев в формате RepositoriesPanel (localStorage `gitstream:repo-tree`). */
export function repoTreeFixture() {
  const repo = (id: string, r: MockRepoDef, hasChanges: boolean) => ({
    id, type: "repo" as const, name: r.name, path: r.path, branch: r.branch, hasChanges,
  });
  const [gs, tp, ia, df, nt] = MOCK_REPOS;
  return [
    {
      id: "f1", type: "folder" as const, name: "Work", expanded: true,
      children: [repo("r1", gs, true), repo("r2", tp, false), repo("r3", ia, false)],
    },
    {
      id: "f2", type: "folder" as const, name: "Personal", expanded: true,
      children: [repo("r4", df, false), repo("r5", nt, false)],
    },
  ];
}

/** Дерево со вложенными папками (`?mockTree=nested`) — проверка рендера глубины > 1. */
export function nestedRepoTreeFixture() {
  const [work, personal] = repoTreeFixture();
  const [gs, tp, ia] = work.children;
  return [
    {
      ...work,
      children: [
        gs,
        {
          id: "f3", type: "folder" as const, name: "Plugins", expanded: true,
          children: [
            tp,
            { id: "f4", type: "folder" as const, name: "Infra", expanded: true, children: [ia] },
          ],
        },
      ],
    },
    personal,
  ];
}

// ---------------------------------------------------------------------------
// Ref-метки (порт parse_ref_labels из query.rs)
// ---------------------------------------------------------------------------
export function parseRefLabels(raw: string | undefined, remotes: string[] = ["origin"]): RefLabel[] {
  if (!raw || !raw.trim()) return [];
  const out: RefLabel[] = [];
  for (const part of raw.split(", ")) {
    const r = part.trim();
    if (!r) continue;
    if (r === "HEAD") { out.push({ name: "HEAD", kind: "head" }); continue; }
    if (r.startsWith("HEAD -> ")) { out.push({ name: r.slice(8), kind: "current-branch" }); continue; }
    if (r.startsWith("tag: ")) { out.push({ name: r.slice(5), kind: "tag" }); continue; }
    if (remotes.some((rem) => r.startsWith(`${rem}/`))) {
      if (r.endsWith("/HEAD")) continue;
      out.push({ name: r, kind: "remote-branch" });
      continue;
    }
    out.push({ name: r, kind: "local-branch" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lane-граф (порт assign_lanes из src-tauri/src/git/graph.rs)
// ---------------------------------------------------------------------------
const COLORS = 6;

export function assignLanes(commits: CommitInfo[]): void {
  const lanes: (string | null)[] = [];
  for (const commit of commits) {
    const oid = commit.oid;
    const lines: GraphLine[] = [];
    let col = lanes.indexOf(oid);
    const laneWasActive = col !== -1;
    if (!laneWasActive) {
      col = lanes.indexOf(null);
      if (col === -1) { lanes.push(null); col = lanes.length - 1; }
    }
    for (let i = 0; i < lanes.length; i++) {
      if (i !== col && lanes[i] === oid) {
        lines.push({ from_column: i, to_column: col, color: i % COLORS, style: i > col ? "merge-left" : "merge-right" });
        lanes[i] = null;
      }
    }
    lanes[col] = null;
    for (let i = 0; i < lanes.length; i++) {
      if (i !== col && lanes[i] !== null) {
        lines.push({ from_column: i, to_column: i, color: i % COLORS, style: "straight" });
      }
    }
    lines.push({ from_column: col, to_column: col, color: col % COLORS, style: laneWasActive ? "straight" : "tip" });
    const [first, ...rest] = commit.parents;
    if (first !== undefined) {
      lanes[col] = first;
      for (const p of rest) {
        let j = lanes.indexOf(p);
        if (j === col) continue;
        if (j === -1) j = lanes.indexOf(null);
        if (j === -1) { lanes.push(null); j = lanes.length - 1; }
        lanes[j] = p;
        lines.push({ from_column: col, to_column: j, color: j % COLORS, style: "fork" });
      }
    }
    commit.column = col;
    commit.lines = lines;
  }
}

function specsToCommits(specs: CommitSpec[], salt: string, unpushed: Set<string>): CommitInfo[] {
  const oidOf = (id: string) => fakeOid(`${salt}:${id}`);
  const commits = specs.map<CommitInfo>((s) => {
    const oid = oidOf(s.id);
    const author = AUTHORS[s.a];
    return {
      oid,
      short_oid: oid.slice(0, 7),
      message: s.m,
      author: author.name,
      author_email: author.email,
      date: s.d,
      parents: s.p.map(oidOf),
      refs: parseRefLabels(s.r),
      column: 0,
      lines: [],
      unpushed: unpushed.has(s.id),
    };
  });
  assignLanes(commits);
  return commits;
}

export function gitstreamCommits(): CommitInfo[] {
  return specsToCommits(GITSTREAM_SPECS, "gitstream", new Set(["s1", "s2"]));
}

export function gitstreamOid(id: string): string {
  return fakeOid(`gitstream:${id}`);
}

export function smallRepoCommits(name: string, branch: string): CommitInfo[] {
  const subjects = SMALL_REPO_SUBJECTS[name] ?? ["initial commit"];
  const authorKeys = Object.keys(AUTHORS) as (keyof typeof AUTHORS)[];
  const base = Date.parse("2026-12-10T12:00:00+03:00");
  const specs: CommitSpec[] = subjects.map((m, i) => ({
    id: `x${i}`,
    p: i + 1 < subjects.length ? [`x${i + 1}`] : [],
    a: authorKeys[(i * 3 + name.length) % authorKeys.length],
    d: new Date(base - i * 86400000 * (1 + (i % 3))).toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    m,
    r: i === 0 ? `HEAD -> ${branch}, origin/${branch}` : i === 2 ? "tag: v0.3.0" : undefined,
  }));
  return specsToCommits(specs, name, new Set());
}

// ---------------------------------------------------------------------------
// Diff'ы: unified-текст → FileDiff (порт parse_diff_single из query.rs)
// ---------------------------------------------------------------------------
export function parseDiff(text: string, fallbackPath: string): FileDiff {
  const hunks: DiffHunk[] = [];
  let lines: DiffLine[] = [];
  let header = "";
  let raw = "";
  let patchHeader = "";
  let seenHunk = false;
  let ins = 0;
  let del = 0;
  let oldLine = 0;
  let newLine = 0;
  let path = fallbackPath;
  const push = () => { hunks.push({ header, lines, raw }); lines = []; raw = ""; };
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ b/")) path = line.slice(6).split("\t")[0];
    if (line.startsWith("@@ ")) {
      if (header) push();
      seenHunk = true;
      header = line;
      raw += line + "\n";
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      oldLine = m ? Number(m[1]) : 1;
      newLine = m ? Number(m[2]) : 1;
    } else if (!seenHunk) {
      if (line) patchHeader += line + "\n";
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      ins++;
      lines.push({ kind: "added", old_lineno: null, new_lineno: newLine++, content: line.slice(1) });
      raw += line + "\n";
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      del++;
      lines.push({ kind: "removed", old_lineno: oldLine++, new_lineno: null, content: line.slice(1) });
      raw += line + "\n";
    } else if (line.startsWith(" ")) {
      lines.push({ kind: "context", old_lineno: oldLine++, new_lineno: newLine++, content: line.slice(1) });
      raw += line + "\n";
    }
  }
  if (header) push();
  return {
    path, hunks, insertions: ins, deletions: del, header: patchHeader,
    binary: false, old_image: null, new_image: null, byte_size: null,
  };
}

/** Собирает unified diff из «тела» с маркерами хунков. */
function udiff(path: string, kind: "M" | "A" | "D", body: string): string {
  const head =
    kind === "A"
      ? `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..3f2a9c1\n--- /dev/null\n+++ b/${path}\n`
      : kind === "D"
        ? `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex 8c1e2d4..0000000\n--- a/${path}\n+++ /dev/null\n`
        : `diff --git a/${path} b/${path}\nindex 4b7a1e0..9d03f6c 100644\n--- a/${path}\n+++ b/${path}\n`;
  return head + body.replace(/^\n/, "");
}

/** Всё содержимое как добавленное (новый/untracked файл). */
function addedFile(path: string, content: string): string {
  const ls = content.replace(/\n$/, "").split("\n");
  return udiff(path, "A", `@@ -0,0 +1,${ls.length} @@\n` + ls.map((l) => "+" + l).join("\n") + "\n");
}

function deletedFile(path: string, content: string): string {
  const ls = content.replace(/\n$/, "").split("\n");
  return udiff(path, "D", `@@ -1,${ls.length} +0,0 @@\n` + ls.map((l) => "-" + l).join("\n") + "\n");
}

const SYNC_TOAST_DIFF = `
@@ -3,12 +3,16 @@ import { computed } from "vue";
 import { useI18n } from "@/composables/useI18n";
 import { useSync } from "@/composables/useSync";
 import ToastCard from "./ToastCard.vue";
+import type { RemedyId } from "@/types";

 const emit = defineEmits<{ changed: [] }>();
 const { i18n } = useI18n();
-const { situation, busy, dismiss } = useSync();
+const { situation, busy, dismiss, applyRemedy } = useSync();

 const title = computed(() =>
   situation.value ? i18n.value.sync.situations[situation.value.id].title : "",
 );
+
+// Рекомендованное решение — первым, опасные — последними.
+const remedies = computed(() => [...(situation.value?.remedies ?? [])].sort(byDanger));
 </script>
@@ -41,9 +45,14 @@ const title = computed(() =>
     <template #actions>
-      <button class="toast-btn" :disabled="busy" @click="dismiss()">
-        {{ i18n.common.close }}
-      </button>
+      <button
+        v-for="r in remedies"
+        :key="r.id"
+        class="toast-btn"
+        :class="[\`toast-btn--\${r.danger}\`, { primary: r.recommended }]"
+        :disabled="busy"
+        @click="run(r.id as RemedyId)"
+      >{{ i18n.sync.remedies[r.id] }}</button>
     </template>
   </ToastCard>
 </template>
`;

const DIAGNOSE_RS = `use serde::Serialize;

use super::error::GitError;
use super::query::run_git;
use std::path::Path;

/// Распознанная проблема синхронизации ветки с remote.
#[derive(Serialize, Debug, Clone)]
pub struct Situation {
    pub id: &'static str,
    pub severity: &'static str,
    pub ahead: u32,
    pub behind: u32,
    pub branch: String,
    pub target_ref: String,
    pub remedies: Vec<Remedy>,
}

#[derive(Serialize, Debug, Clone)]
pub struct Remedy {
    pub id: &'static str,
    pub danger: &'static str,
    pub recommended: bool,
}

/// Переписанный коммит: деревья совпадают, SHA разные (amend / rebase).
fn is_rewrite(repo: &Path, local: &str, remote: &str) -> bool {
    let tree = |r: &str| run_git(repo, &["rev-parse", &format!("{r}^{{tree}}")]).ok();
    tree(local).is_some() && tree(local) == tree(remote)
}

pub fn diagnose(repo: &Path, remote: &str) -> Result<Option<Situation>, GitError> {
    let branch = run_git(repo, &["branch", "--show-current"])?.trim().to_string();
    let target = format!("{remote}/{branch}");
    let counts = run_git(repo, &["rev-list", "--left-right", "--count", &format!("HEAD...{target}")])?;
    let mut it = counts.split_whitespace().map(|n| n.parse::<u32>().unwrap_or(0));
    let (ahead, behind) = (it.next().unwrap_or(0), it.next().unwrap_or(0));
    if behind == 0 {
        return Ok(None);
    }
    let rewrite = is_rewrite(repo, "HEAD", &target);
    Ok(Some(Situation {
        id: if rewrite { "diverged_rewrite" } else { "diverged" },
        severity: if rewrite { "info" } else { "warn" },
        ahead,
        behind,
        branch,
        target_ref: target,
        remedies: Vec::new(),
    }))
}
`;

const USE_SYNC_DIFF = `
@@ -18,7 +18,9 @@ const currentRemote = ref<string>("");
 // Смена репозитория делает прежнюю ситуацию неактуальной — иначе бар с
 // проблемой репо A висел бы над репо B, а его кнопки применились бы к B.
 watch(useRepo().repoPath, () => {
-  situation.value = null;
+  if (busy.value) return;
+  situation.value = null;
+  currentRemote.value = "";
 });

 // Каждая новая распознанная ситуация дублируется в Git output.
@@ -52,14 +54,19 @@ export function useSync() {
     const remote = currentRemote.value;
     busy.value = true;
     const ts = networkTimeoutSecs.value;
     try {
       switch (remedy) {
         case "push_force_lease":
-          await invoke("do_push_force_lease", { repoPath: repoPath.value, remote });
+          // Backup-ref refs/gitstream/backup/<branch> создаётся на стороне Rust.
+          await invoke("do_push_force_lease", { repoPath: repoPath.value, remote, timeoutSecs: ts });
           break;
         case "fetch":
-          await invoke("do_fetch", { repoPath: repoPath.value, remote });
+          await invoke("do_fetch", { repoPath: repoPath.value, remote, prune: false, timeoutSecs: ts });
           break;
       }
+      // Переспрашиваем диагноз: если решено — situation станет null.
       await diagnose(remote);
     } catch (e) {
       logError(String(e));
@@ -88,6 +95,10 @@ export function useSync() {
   function dismiss() {
     situation.value = null;
   }

-  return { situation, busy, diagnose, applyRemedy, dismiss };
+  function hasSituation() {
+    return situation.value !== null;
+  }
+
+  return { situation, busy, diagnose, applyRemedy, dismiss, hasSituation };
 }
`;

const RU_LOCALE_DIFF = `
@@ -212,8 +212,12 @@ export const ru = {
   sync: {
     situations: {
       diverged_rewrite: {
-        title: "Коммит переписан",
-        detail: "Локальный коммит отличается от remote",
+        title: "Коммит переписан локально",
+        detail: "Локальная ветка впереди на {ahead} и позади на {behind}: похоже на amend или rebase.",
       },
+      diverged: {
+        title: "Ветки разошлись",
+        detail: "На обеих сторонах есть свои коммиты: впереди {ahead}, позади {behind}.",
+      },
     },
     remedies: {
       push_force_lease: "Force push (with lease)",
@@ -230,4 +234,5 @@ export const ru = {
       fetch: "Fetch",
     },
+    backupHint: "Резервная копия: refs/gitstream/backup/{branch}",
   },
 };
`;

const SYNC_DOC_MD = `# Sync Assistant

Когда push отклонён (non-fast-forward), GitStream не показывает голую ошибку,
а распознаёт ситуацию и предлагает безопасное решение в один клик.

## Ситуации

| id                 | Что произошло                        | Рекомендация         |
|--------------------|--------------------------------------|----------------------|
| diverged_rewrite   | amend / rebase уже запушенного коммита | force-with-lease   |
| diverged           | на обеих сторонах свои коммиты        | pull --rebase        |

## Гарантии

- force-push только через \`--force-with-lease\`;
- перед ним создаётся backup-ref \`refs/gitstream/backup/<branch>\`;
- никаких тихих деструктивных действий.
`;

const PUSH_ERROR_VUE = `<script setup lang="ts">
// Устаревший баннер ошибки push — заменён SyncToast.
defineProps<{ message: string }>();
const emit = defineEmits<{ close: [] }>();
</script>

<template>
  <div class="push-error">
    <span class="push-error__text">{{ message }}</span>
    <button class="push-error__close" @click="emit('close')">×</button>
  </div>
</template>
`;

/** Diff'ы файлов рабочей копии (ключ — путь). */
export function workingTreeDiffText(path: string): string | null {
  switch (path) {
    case "src/components/toasts/SyncToast.vue": return udiff(path, "M", SYNC_TOAST_DIFF);
    case "src-tauri/src/git/diagnose.rs": return addedFile(path, DIAGNOSE_RS);
    case "src/composables/useSync.ts": return udiff(path, "M", USE_SYNC_DIFF);
    case "src/locales/ru.ts": return udiff(path, "M", RU_LOCALE_DIFF);
    case "docs/sync-assistant.md": return addedFile(path, SYNC_DOC_MD);
    case "src/legacy/PushError.vue": return deletedFile(path, PUSH_ERROR_VUE);
    default: return null;
  }
}

/** Начальное состояние рабочей копии gitstream. */
export function initialWorkingTree(): { path: string; state: "modified" | "added" | "deleted" | "untracked"; staged: boolean }[] {
  return [
    { path: "src/components/toasts/SyncToast.vue", state: "modified", staged: true },
    { path: "src-tauri/src/git/diagnose.rs", state: "added", staged: true },
    { path: "src/composables/useSync.ts", state: "modified", staged: false },
    { path: "src/locales/ru.ts", state: "modified", staged: false },
    { path: "docs/sync-assistant.md", state: "untracked", staged: false },
    { path: "src/legacy/PushError.vue", state: "deleted", staged: false },
  ];
}

// ---------------------------------------------------------------------------
// Файлы коммитов: набор правдоподобных изменений, выбирается по oid.
// ---------------------------------------------------------------------------
const COMMIT_FILE_POOL: { path: string; diff: string }[] = [
  {
    path: "src/components/CommitGraph.vue",
    diff: `
@@ -112,10 +112,14 @@ function laneX(col: number): number {
   return GRAPH_PAD + col * LANE_W + LANE_W / 2;
 }

-const graphColW = computed(() => GRAPH_PAD * 2 + maxLanes.value * LANE_W);
+// Ширина колонки графа монотонна при подгрузке истории — без прыжков.
+const graphColW = computed(() => {
+  widest = Math.max(widest, GRAPH_PAD * 2 + Math.min(maxLanes.value, LANE_LIMIT) * LANE_W);
+  return widest;
+});

 function dotFill(commit: CommitInfo): string {
-  return commit.unpushed ? laneColor(commit.column) : "var(--bg-primary)";
+  return commit.unpushed ? laneColor(commit.column) : "var(--graph-dot-bg)";
 }
@@ -301,7 +305,9 @@ function onContextMenu(e: MouseEvent, oid: string) {
   e.preventDefault();
   ctxOid.value = oid;
-  ctxPos.value = { x: e.clientX, y: e.clientY };
+  const menuH = 320;
+  const y = Math.min(e.clientY, window.innerHeight - menuH);
+  ctxPos.value = { x: e.clientX, y };
 }
`,
  },
  {
    path: "src-tauri/src/git/query.rs",
    diff: `
@@ -362,9 +362,12 @@ pub fn log(repo_path: &Path, limit: Option<usize>) -> Result<Vec<CommitInfo>, GitError> {
     let mut args: Vec<String> = vec![
         "log".into(),
         "--topo-order".into(),
-        "--branches".into(),
+        "--branches".into(),
+        "--tags".into(),
     ];
+    // Входящие (fetched, но не влитые) коммиты тоже попадают в граф.
+    args.extend(upstream_refs(repo_path));
     if let Some(n) = limit {
         args.push(format!("-n{}", n));
     }
@@ -401,7 +404,7 @@ pub fn file_log(repo_path: &Path, file: &str) -> Result<Vec<CommitInfo>, GitError> {
             "log",
             "--follow",
-            "--format=%H",
+            &format!("--format={}", LOG_FORMAT),
             "--",
             file,
         ],
`,
  },
  {
    path: "src/locales/en.ts",
    diff: `
@@ -88,6 +88,9 @@ export const en = {
     pull: "Pull",
     push: "Push",
     fetch: "Fetch",
+    fetchAll: "Fetch all remotes",
+    fetchPrune: "Fetch (prune)",
+    stash: "Stash…",
   },
   files: {
     title: "Files",
`,
  },
  {
    path: "package.json",
    diff: `
@@ -1,7 +1,7 @@
 {
   "name": "gitstream",
   "private": true,
-  "version": "1.3.3",
+  "version": "1.3.4",
   "license": "MIT",
   "type": "module",
   "scripts": {
`,
  },
  {
    path: "src-tauri/Cargo.toml",
    diff: `
@@ -1,6 +1,6 @@
 [package]
 name = "gitstream"
-version = "1.3.3"
+version = "1.3.4"
 description = "Git GUI on Tauri"
 edition = "2021"
`,
  },
  {
    path: "README.md",
    diff: `
@@ -14,8 +14,10 @@ GitStream — Git GUI on Vue.js + Tauri with a non-blocking UI.
 ## Download

-- [GitStream 1.3.2 — AppImage](https://example.dev/releases/v1.3.2)
-- [GitStream 1.3.2 — deb](https://example.dev/releases/v1.3.2)
+- [GitStream 1.3.4 — AppImage](https://example.dev/releases/v1.3.4)
+- [GitStream 1.3.4 — deb](https://example.dev/releases/v1.3.4)
+
+Previous release: [v1.3.3](https://example.dev/releases/v1.3.3)

 ## Features

`,
  },
  {
    path: "src/composables/useToast.ts",
    diff: `
@@ -1,9 +1,15 @@
 import { reactive } from "vue";
+import { logNotice } from "@/composables/useProgress";

 export interface Toast {
   id: number;
   kind: "info" | "success" | "error";
   text: string;
+  /** мс до автоскрытия; 0 — висит до закрытия */
+  timeout: number;
 }

 const toasts = reactive<Toast[]>([]);
+let seq = 0;
+
+export function showToast(kind: Toast["kind"], text: string, timeout = 5000) {
+  logNotice(text);
+  toasts.push({ id: ++seq, kind, text, timeout: kind === "error" ? 0 : timeout });
+}
`,
  },
];

export function commitFilesFor(oid: string, message: string): FileDiff[] {
  const subject = message.split("\n")[0];
  let picks: number[];
  if (/bump version/.test(subject)) picks = [3, 4];
  else if (/^docs/.test(subject)) picks = [5];
  else if (/toast|notice/i.test(subject)) picks = [6, 2];
  else {
    const n = parseInt(oid.slice(0, 6), 16);
    picks = [n % 3, (n >> 3) % 3 === n % 3 ? 2 : (n >> 3) % 3, 5].filter((v, i, a) => a.indexOf(v) === i);
  }
  return picks.map((i) => parseDiff(udiff(COMMIT_FILE_POOL[i].path, "M", COMMIT_FILE_POOL[i].diff), COMMIT_FILE_POOL[i].path));
}

/** Список tracked-файлов gitstream (для «Show all files»). */
export function allFilesFixture(): string[] {
  return [
    "README.md", "package.json", "index.html", "vite.config.ts", "tsconfig.json",
    "src/main.ts", "src/App.vue", "src/types/index.ts",
    "src/components/AppToolbar.vue", "src/components/BranchPanel.vue", "src/components/CommitGraph.vue",
    "src/components/CommitDetails.vue", "src/components/DiffPanel.vue", "src/components/FileList.vue",
    "src/components/RepositoriesPanel.vue", "src/components/StatusBar.vue",
    "src/components/toasts/SyncToast.vue", "src/components/toasts/ToastCard.vue",
    "src/composables/useSync.ts", "src/composables/useRepo.ts", "src/composables/useFiles.ts",
    "src/composables/useToast.ts", "src/locales/en.ts", "src/locales/ru.ts",
    "src/legacy/PushError.vue",
    "src-tauri/Cargo.toml", "src-tauri/src/main.rs", "src-tauri/src/commands.rs",
    "src-tauri/src/git/mod.rs", "src-tauri/src/git/query.rs", "src-tauri/src/git/mutation.rs",
    "src-tauri/src/git/graph.rs",
  ];
}

export const SYSTEM_FONTS = [
  "Ubuntu", "Ubuntu Mono", "Inter", "Roboto", "Noto Sans", "Noto Sans Mono", "Open Sans",
  "DejaVu Sans", "DejaVu Sans Mono", "Liberation Sans", "Liberation Mono", "Cantarell",
  "Fira Sans", "Fira Code", "JetBrains Mono", "Source Code Pro", "Hack", "Cascadia Code",
  "IBM Plex Sans", "IBM Plex Mono", "Geist", "Geist Mono", "Manrope", "Onest", "Golos Text",
];
