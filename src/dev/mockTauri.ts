// Dev-мок Tauri IPC: позволяет запускать фронтенд GitStream в обычном браузере
// (`npx vite`) с реалистичными данными — для скриншотов скинов в headless Chrome.
//
// Подключается из src/dev/tauriMockGate.ts только при import.meta.env.DEV и
// отсутствии настоящего window.__TAURI_INTERNALS__. Модуль без побочных
// эффектов на верхнем уровне — prod-сборка вырезает его целиком.
//
// URL-параметры:
//   ?lang=ru|en              — язык (settings.language), по умолчанию en
//   ?mockPush=reject         — push отклоняется (non-fast-forward) → SyncToast
//   ?mockUpdate=appimage|deb|manual|pending|offline — найдено обновление, загрузка идёт ~6 с;
//                hold — загрузка замирает на 41%, fail — обрывается
//   ?act=<steps> / ?preset=  — сценарий действий после загрузки (см. scenario.ts)
//   ?mockKeepStorage=1       — не перезаписывать localStorage фикстурами
import type {
  BlameLine, BranchInfo, CommitInfo, FileDiff, FileStatus, RepoInfo, RepoStats,
  Situation, StashEntry, TagInfo, UpdateInfo,
} from "@/types";
import {
  GITSTREAM_PATH, MOCK_REPOS, SYSTEM_FONTS, allFilesFixture, assignLanes, commitFilesFor,
  fakeOid, gitstreamCommits, initialWorkingTree, nestedRepoTreeFixture, parseDiff, repoTreeFixture, smallRepoCommits,
  workingTreeDiffText,
} from "./fixtures";
import { filterCommits } from "@/utils/commitFilter";
import { startScenario } from "./scenario";
import { handleMail, installMockMail, mergeMockAccounts } from "./mockMail";

type Args = Record<string, unknown>;

/** Уникальная строка для проверки, что мок не попал в prod-бандл. */
export const MOCK_MARKER = "GITSTREAM_DEV_TAURI_MOCK_v1";

interface WtFile {
  path: string;
  state: "modified" | "added" | "deleted" | "untracked";
  staged: boolean;
}

interface RepoState {
  path: string;
  name: string;
  branch: string;
  commits: CommitInfo[];
  files: WtFile[];
  stashes: StashEntry[];
  rich: boolean;
}

interface MockFlags {
  pushReject: boolean;
}

export const mockFlags: MockFlags = { pushReject: false };

const repos = new Map<string, RepoState>();

function repoState(path: unknown): RepoState {
  const p = typeof path === "string" ? path : GITSTREAM_PATH;
  let st = repos.get(p);
  if (st) return st;
  const def = MOCK_REPOS.find((r) => r.path === p);
  const name = def?.name ?? p.split("/").pop() ?? "repo";
  const branch = def?.branch ?? "main";
  if (def?.rich) {
    st = {
      path: p, name, branch, rich: true,
      commits: gitstreamCommits(),
      files: initialWorkingTree(),
      stashes: [
        { index: 0, oid: fakeOid("stash0"), message: "On main: wip: toast layout experiments", date: "2 hours ago" },
        { index: 1, oid: fakeOid("stash1"), message: "On feature/sync-assistant: diagnose spike", date: "3 days ago" },
      ],
    };
  } else {
    st = { path: p, name, branch, rich: false, commits: smallRepoCommits(name, branch), files: [], stashes: [] };
  }
  repos.set(p, st);
  return st;
}

const mockUpdate = () => new URLSearchParams(window.location.search).get("mockUpdate");

function mockUpdateInfo(): UpdateInfo | null {
  const kind = mockUpdate();
  if (!kind) return null;
  if (kind === "offline") throw "HTTP 403";
  return {
    version: "9.9.9",
    release_url: "https://github.com/avv7bc/gitstream/releases",
    install_kind: kind === "deb" || kind === "manual" ? kind : "appimage",
    assets_pending: kind === "pending",
  };
}

async function mockDownloadUpdate() {
  const total = 82 * 1024 * 1024;
  for (let percent = 0; percent <= 100; percent++) {
    emitMockEvent("update_progress", { done: Math.round((total * percent) / 100), total });
    if (percent === 41 && mockUpdate() === "hold") await new Promise(() => {});
    if (percent === 41 && mockUpdate() === "fail") throw "Download failed: connection reset by peer";
    await sleep(60);
  }
  return null;
}

function headCommit(st: RepoState): CommitInfo | undefined {
  return st.commits.find((c) => c.refs.some((r) => r.kind === "current-branch")) ?? st.commits[0];
}

// ---------------------------------------------------------------------------
// События (plugin:event) и колбэки
// ---------------------------------------------------------------------------
const callbacks = new Map<number, (data: unknown) => unknown>();
const listeners = new Map<string, number[]>();
let cbSeq = 1;
let eventSeq = 1;

function transformCallback(callback?: (data: unknown) => unknown, once = false): number {
  const id = cbSeq++;
  callbacks.set(id, (data) => {
    if (once) callbacks.delete(id);
    return callback?.(data);
  });
  return id;
}

export function emitMockEvent(event: string, payload: unknown) {
  for (const handler of listeners.get(event) ?? []) {
    callbacks.get(handler)?.({ event, id: eventSeq++, payload });
  }
}

function gitLog(cmd: string, output = "", success = true) {
  // Как app_log.rs: каждая выполненная git-команда попадает в Git output.
  setTimeout(() => emitMockEvent("git_command", { cmd, output, success }), 0);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function network(op: string, cmd: string, lines: string[]) {
  for (const line of lines) {
    emitMockEvent("network_progress", { op, line });
    await sleep(Math.round(1000 / Math.max(lines.length, 1)));
  }
  gitLog(cmd, lines.join("\n"));
}

// ---------------------------------------------------------------------------
// Ответы на команды
// ---------------------------------------------------------------------------
function fileStatuses(st: RepoState): FileStatus[] {
  return st.files.map((f) => ({ path: f.path, state: f.state, staged: f.staged ? "staged" : "unstaged" }));
}

function emptyDiff(path: string): FileDiff {
  return { path, hunks: [], insertions: 0, deletions: 0, header: "", binary: false, old_image: null, new_image: null, byte_size: null };
}

function branches(st: RepoState): BranchInfo[] {
  if (!st.rich) {
    return [
      { name: st.branch, is_remote: false, upstream: `origin/${st.branch}`, ahead: 0, behind: 0, is_current: true, author: "Alex Voronin" },
      { name: `origin/${st.branch}`, is_remote: true, upstream: null, ahead: 0, behind: 0, is_current: false, author: null },
    ];
  }
  const cur = st.branch;
  const local: BranchInfo[] = [
    { name: "main", is_remote: false, upstream: "origin/main", ahead: 2, behind: 0, is_current: cur === "main", author: "Alex Voronin" },
    { name: "docs/update-readme", is_remote: false, upstream: null, ahead: 0, behind: 0, is_current: cur === "docs/update-readme", author: "Maria Kuznetsova", worktree: { path: "/projects/gitstream-docs", dirty: true } },
    { name: "feature/sync-assistant", is_remote: false, upstream: "origin/feature/sync-assistant", ahead: 0, behind: 0, is_current: cur === "feature/sync-assistant", author: "Ilya Petrov" },
  ];
  const remote: BranchInfo[] = ["origin/feature/sync-assistant", "origin/feature/v2-graphite", "origin/main"].map((name) => ({
    name, is_remote: true, upstream: null, ahead: 0, behind: 0, is_current: false, author: null,
  }));
  return [...local, ...remote];
}

function tags(st: RepoState): TagInfo[] {
  const out: TagInfo[] = [];
  for (const c of st.commits) {
    for (const r of c.refs) {
      if (r.kind === "tag") out.push({ name: r.name, oid: c.short_oid, message: c.message.split("\n")[0] });
    }
  }
  const ver = (n: string) => n.replace(/^v/, "").split(".").map(Number);
  return out.sort((a, b) => {
    const x = ver(a.name), y = ver(b.name);
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  });
}

/** Синтетическая «история» для статистики: фикстура лога короткая, а хитмап
 *  года и помесячный график должны выглядеть живыми. Детерминированно. */
function syntheticStatCommits(st: RepoState): CommitInfo[] {
  if (!st.rich) return [];
  const authors = [
    ["Alex Voronin", "alex.voronin@example.dev", 5],
    ["Maria Kuznetsova", "maria.k@example.dev", 3],
    ["Dmitry Orlov", "d.orlov@example.dev", 2],
    ["Ilya Petrov", "ilya.petrov@example.dev", 1],
  ] as const;
  const weightSum = authors.reduce((s, a) => s + a[2], 0);
  const out: CommitInfo[] = [];
  const start = Date.parse("2026-03-02T12:00:00+03:00");
  const end = Date.parse("2026-12-10T12:00:00+03:00");
  let seed = 1234567;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
  for (let t = start, day = 0; t <= end; t += 86400000, day++) {
    const wd = new Date(t).getDay();
    const burst = Math.sin(day / 9) > 0.3 ? 2 : 0;
    const n = wd === 0 || wd === 6 ? (rnd() < 0.25 ? 1 : 0) : Math.floor(rnd() * (3 + burst));
    for (let i = 0; i < n; i++) {
      let pick = rnd() * weightSum;
      const a = authors.find((x) => (pick -= x[2]) < 0) ?? authors[0];
      const hour = 9 + Math.floor(rnd() * 11);
      const d = new Date(t + (hour - 12) * 3600000 + Math.floor(rnd() * 3600000));
      out.push({
        oid: fakeOid(`syn:${day}:${i}`), short_oid: "", message: "", author: a[0], author_email: a[1],
        date: d.toISOString(), parents: [], refs: [], column: 0, lines: [], unpushed: false,
      });
    }
  }
  return out;
}

function repoStats(st: RepoState, sinceDays: number | null): RepoStats {
  const now = Date.parse("2026-12-15T12:00:00+03:00");
  const commits = [...st.commits, ...syntheticStatCommits(st)]
    .filter((c) => sinceDays == null || now - Date.parse(c.date) <= sinceDays * 86400000);
  const authors = new Map<string, RepoStats["authors"][number] & { days: Set<string> }>();
  const byWeekday = [0, 0, 0, 0, 0, 0, 0];
  const byHour = new Array<number>(24).fill(0);
  const byMonth = new Map<string, number>();
  const byDay = new Map<string, number>();
  let ins = 0, del = 0;
  for (const c of commits) {
    const d = new Date(c.date);
    const day = c.date.slice(0, 10);
    const n = parseInt(c.oid.slice(0, 4), 16);
    const ci = 5 + (n % 120), cd = n % 47;
    ins += ci; del += cd;
    byWeekday[(d.getDay() + 6) % 7]++;
    byHour[d.getHours()]++;
    byMonth.set(c.date.slice(0, 7), (byMonth.get(c.date.slice(0, 7)) ?? 0) + 1);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
    const a = authors.get(c.author_email) ?? {
      name: c.author, email: c.author_email, commits: 0, insertions: 0, deletions: 0,
      active_days: 0, first_date: day, last_date: day, days: new Set<string>(),
    };
    a.commits++; a.insertions += ci; a.deletions += cd; a.days.add(day);
    if (day < a.first_date) a.first_date = day;
    if (day > a.last_date) a.last_date = day;
    authors.set(c.author_email, a);
  }
  const list = [...authors.values()].map(({ days, ...a }) => ({ ...a, active_days: days.size }))
    .sort((a, b) => b.commits - a.commits);
  const dates = commits.map((c) => c.date.slice(0, 10)).sort();
  return {
    total_commits: commits.length,
    total_insertions: ins,
    total_deletions: del,
    first_commit_date: dates[0] ?? "",
    last_commit_date: dates[dates.length - 1] ?? "",
    active_days: byDay.size,
    total_authors: list.length,
    authors: list,
    by_weekday: byWeekday,
    by_hour: byHour,
    by_month: [...byMonth.entries()].sort().map(([month, commits]) => ({ month, commits })),
    by_day: [...byDay.entries()].sort().map(([date, count]) => ({ date, count })),
  };
}

const BLAME_SOURCE = `import { ref, watch } from "vue";
import { invoke, logError, logNotice } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useRepo } from "@/composables/useRepo";
import type { RemedyId, Situation } from "@/types";

const situation = ref<Situation | null>(null);
const busy = ref(false);
const currentRemote = ref<string>("");

watch(useRepo().repoPath, () => {
  situation.value = null;
  currentRemote.value = "";
});

export function useSync() {
  const { repoPath } = useRepo();

  async function diagnose(remote: string) {
    if (!repoPath.value) return;
    currentRemote.value = remote;
    try {
      situation.value = await invoke<Situation | null>("do_diagnose_sync", {
        repoPath: repoPath.value,
        remote,
      });
    } catch (e) {
      logError(String(e));
      situation.value = null;
    }
  }

  function dismiss() {
    situation.value = null;
  }

  return { situation, busy, diagnose, dismiss };
}`;

function blame(st: RepoState): BlameLine[] {
  const commits = st.commits.slice(0, 12);
  const lines = BLAME_SOURCE.split("\n");
  let group = 0;
  return lines.map((content, i) => {
    if (i > 0 && (i * 7) % 9 < 2) group = (group + 1 + (i % 3)) % commits.length;
    const c = commits[group];
    return {
      oid: c.oid, short_oid: c.short_oid, author: c.author,
      author_time: Math.floor(Date.parse(c.date) / 1000),
      summary: c.message.split("\n")[0], line_no: i + 1, content,
    };
  });
}

function commitDiffs(st: RepoState, oid: string): FileDiff[] {
  const c = st.commits.find((x) => x.oid === oid);
  return commitFilesFor(oid, c?.message ?? "");
}

function doCommit(st: RepoState, message: string, amend: boolean): string {
  const head = headCommit(st);
  const staged = st.files.filter((f) => f.staged);
  st.files = st.files.filter((f) => !f.staged);
  const oid = fakeOid(`${st.name}:commit:${Date.now()}:${message}`);
  const author = { name: "Alex Voronin", email: "alex.voronin@example.dev" };
  const commit: CommitInfo = {
    oid, short_oid: oid.slice(0, 7), message: message.trim() || "(no message)",
    author: author.name, author_email: author.email,
    date: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    parents: amend && head ? head.parents : head ? [head.oid] : [],
    refs: [{ name: st.branch, kind: "current-branch" }],
    column: 0, lines: [], unpushed: true,
  };
  if (head) head.refs = head.refs.filter((r) => r.kind !== "current-branch");
  if (amend && head) st.commits = st.commits.filter((c) => c !== head);
  st.commits = [commit, ...st.commits];
  assignLanes(st.commits);
  gitLog(`git commit${amend ? " --amend" : ""} -F -`, `[${st.branch} ${commit.short_oid}] ${commit.message.split("\n")[0]}\n ${staged.length} files changed`);
  return commit.short_oid;
}

function setStaged(st: RepoState, files: unknown, staged: boolean) {
  const list = Array.isArray(files) ? (files as string[]) : [];
  for (const f of st.files) {
    if (!list.includes(f.path)) continue;
    f.staged = staged;
    if (staged && f.state === "untracked") f.state = "added";
    else if (!staged && f.state === "added" && f.path === "docs/sync-assistant.md") f.state = "untracked";
  }
  gitLog(`git ${staged ? "add" : "reset -q HEAD"} -- ${list.join(" ")}`);
}

function situationFixture(st: RepoState): Situation {
  return {
    id: "diverged", severity: "warn", ahead: 2, behind: 1, branch: st.branch, target_ref: `origin/${st.branch}`,
    remedies: [
      { id: "pull_rebase", danger: "safe", recommended: true },
      { id: "pull_merge", danger: "safe", recommended: false },
      { id: "push_force_lease", danger: "danger", recommended: false },
    ],
  };
}

let settings: Record<string, unknown> = {
  network_timeout_secs: 10,
  background_fetch_minutes: 0,
  close_to_tray: true,
  workbench_font_family: "",
  workbench_font_size: 15,
  editor_font_family: "",
  editor_font_size: 13,
  language: "en",
  files_tree_view: false,
  files_show_all: false,
};

let pushRejected = false;

const graphVersions = new WeakMap<RepoState, { id: number; commits: CommitInfo[] }>();
let graphVersion = 0;

async function handle(cmd: string, args: Args): Promise<unknown> {
  if (cmd.startsWith("mail_")) return handleMail(cmd, args, emitMockEvent);
  const st = () => repoState(args.repoPath);
  switch (cmd) {
    // --- Tauri-плагины ---
    case "plugin:event|listen": {
      const ev = String(args.event);
      const arr = listeners.get(ev) ?? [];
      arr.push(args.handler as number);
      listeners.set(ev, arr);
      return args.handler;
    }
    case "plugin:event|unlisten": {
      const arr = listeners.get(String(args.event));
      if (arr) {
        const i = arr.indexOf(args.eventId as number);
        if (i !== -1) arr.splice(i, 1);
      }
      return null;
    }
    case "plugin:event|emit":
    case "plugin:event|emit_to":
      emitMockEvent(String(args.event), args.payload);
      return null;
    case "plugin:window|set_title":
      document.title = String(args.value ?? document.title);
      return null;
    case "plugin:dialog|open":
    case "plugin:dialog|save":
      return null;
    case "plugin:dialog|message":
    case "plugin:dialog|ask":
    case "plugin:dialog|confirm":
      return true;

    // --- Настройки / окружение ---
    case "update_tray": return null;
    case "hide_to_tray": return false;
    case "import_settings": {
      const accounts = mergeMockAccounts(args.accounts as import("@/types/mail").MailAccount[]);
      sessionStorage.setItem("mockSettingsImport", JSON.stringify({ settings: args.settings, accounts }));
      return null;
    }
    case "get_settings": return { ...settings };
    case "set_settings": settings = { ...(args.settings as Args) }; return null;
    case "list_system_fonts": return [...SYSTEM_FONTS];
    case "check_for_update": return mockUpdateInfo();
    case "download_update": return mockDownloadUpdate();
    case "install_update":
    case "restart_to_update":
    case "open_url":
    case "ensure_credential_helper":
    case "askpass_respond":
      return null;

    // --- Репозиторий ---
    case "get_repo_info": {
      const s = st();
      const info: RepoInfo = { path: s.path, current_branch: s.branch, head_oid: headCommit(s)?.oid ?? "" };
      return info;
    }
    case "get_worktree_paths": return [st().path];
    case "check_repo_path": {
      const p = String(args.path ?? "");
      return { exists: true, is_git_repo: repos.has(p) || MOCK_REPOS.some((r) => r.path === p), display_name: p.split("/").pop() ?? p };
    }
    case "do_init": {
      const p = String(args.path ?? "/home/dev/new-repo");
      return { path: p, current_branch: "main", head_oid: "" } satisfies RepoInfo;
    }
    case "do_clone":
      await network("clone", `git clone ${String(args.url ?? "")}`, ["Cloning into 'repo'...", "Receiving objects: 100% (1532/1532), 2.41 MiB | 8.20 MiB/s, done.", "Resolving deltas: 100% (901/901), done."]);
      return String(args.path ?? args.dest ?? "/home/dev/projects/cloned");
    case "get_repo_state": return "clean";
    case "get_recovery_entries": return [];
    case "do_undo_operation": return null;

    // --- Чтение ---
    case "get_status": return fileStatuses(st());
    case "list_all_files": return st().rich ? allFilesFixture() : ["README.md"];
    case "list_files_at": return st().rich ? allFilesFixture().filter((f) => f !== "src-tauri/src/git/diagnose.rs") : ["README.md"];
    case "open_graph_history": {
      if (!args.repoPath) return null;
      const snapshot = st();
      let version = graphVersions.get(snapshot);
      if (version?.commits !== snapshot.commits) {
        version = { id: ++graphVersion, commits: snapshot.commits };
        graphVersions.set(snapshot, version);
      }
      return version.id;
    }
    case "get_graph_window":
    case "get_graph_page": {
      const snapshot = [...repos.values()].find(repo => graphVersions.get(repo)?.id === args.id);
      if (!snapshot) throw new Error("Graph history changed");
      const offset = Number(args.offset ?? 0);
      const commits = graphVersions.get(snapshot)!.commits;
      if (cmd === "get_graph_window") {
        const count = Math.min(commits.length, Math.ceil(Number(args.minimumRows) / 500) * 500);
        const start = Math.max(0, Math.floor(Math.min(Number(args.anchor), count - 1) / 500) * 500 - 500);
        return {
          count, start, first: commits[0], selected: commits.slice(0, count).find(c => c.oid === args.selectedOid),
          commits: commits.slice(start, Math.min(start + 1500, count)), has_more: count < commits.length,
          head_index: commits.slice(0, count).findIndex(c => c.refs.some(r => r.kind === "current-branch")),
        };
      }
      return { commits: commits.slice(offset, offset + 500), has_more: commits.length > offset + 500 };
    }
    case "get_log": {
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      const all = st().commits;
      return limit ? all.slice(0, limit) : all;
    }
    case "search_history": {
      const query = String(args.query ?? "").trim();
      const empty = { commits: [], next_offset: null, exact: false, ambiguous: false };
      if (!query) return empty;
      const all = st().commits;
      const revision = /^HEAD(?:~(\d+))?$/.exec(query);
      const target = revision ? all[Number(revision[1] ?? 0)] : all.find(c =>
        c.oid === query || c.short_oid === query || c.refs.some(ref => ref.name === query)
      );
      if (target) return { ...empty, commits: [target], exact: true };
      const offset = Number(args.offset ?? 0);
      const matches = filterCommits(all, query);
      return { ...empty, commits: matches.slice(offset, offset + 100),
        next_offset: offset + 100 < matches.length ? offset + 100 : null };
    }
    case "get_file_log": {
      const s = st();
      return s.commits.filter((_, i) => i % 4 === 1 || i === 0).slice(0, 9);
    }
    case "get_blame": return blame(st());
    case "get_branches": return branches(st());
    case "get_tags": return tags(st());
    case "get_stashes": return st().stashes;
    case "get_branch_stamp": return "mock";
    case "get_remotes": return ["origin"];
    case "get_remote_urls": return [{ name: "origin", url: `git@github.com:example-dev/${st().name}.git` }];
    case "get_tag_sync_status":
      await sleep(300);
      return tags(st()).map((t, i) => ({ name: t.name, status: i === 0 ? "local_only" : "synced" }));
    case "get_pull_target": {
      const s = st();
      return { branch: s.branch, head: headCommit(s)?.oid ?? "", remote: "origin", reference: `origin/${s.branch}` };
    }
    case "get_branch_worktree_deletion": return null;
    case "get_conflict_preview": return [];
    case "get_conflict_document": return { revision: "0", text: "", base: null };
    case "get_repo_stats": {
      await sleep(150);
      return repoStats(st(), typeof args.sinceDays === "number" ? args.sinceDays : null);
    }

    case "get_stash_files":
      return [{ path: "src/composables/useSync.ts", untracked: false }];
    case "get_stash_file_diff": {
      const file = (args.file as { path: string }).path;
      const patch = workingTreeDiffText(file);
      return patch ? parseDiff(patch, file) : emptyDiff(file);
    }
    // --- Diff ---
    case "get_diff_file": {
      const file = String(args.file ?? "");
      const text = workingTreeDiffText(file);
      return text ? parseDiff(text, file) : emptyDiff(file);
    }
    case "get_commit_paths": {
      const oids = args.oids as string[];
      return Object.fromEntries(oids.map((oid) => [oid, commitDiffs(st(), oid).map((diff) => diff.path)]));
    }
    case "get_diff_commit": return commitDiffs(st(), String(args.oid ?? "")).map(f => ({ ...f, state: "modified" }));
    case "get_diff_commit_file": {
      const file = String(args.file ?? "");
      return commitDiffs(st(), String(args.oid ?? "")).find((d) => d.path === file) ?? emptyDiff(file);
    }

    // --- Мутации рабочей копии ---
    case "stage_files": setStaged(st(), args.files, true); return null;
    case "unstage_files": setStaged(st(), args.files, false); return null;
    case "discard_files":
    case "remove_files":
    case "delete_files": {
      const s = st();
      const list = Array.isArray(args.files) ? (args.files as string[]) : [];
      s.files = s.files.filter((f) => !list.includes(f.path));
      gitLog(`git ${cmd === "discard_files" ? "checkout --" : "rm"} ${list.join(" ")}`);
      return null;
    }
    case "stage_hunk":
    case "unstage_hunk":
    case "discard_hunk":
    case "apply_lines":
      gitLog("git apply --cached --recount -");
      return null;
    case "do_commit": return doCommit(st(), String(args.message ?? ""), args.amend === true);
    case "do_stash_save":
    case "do_stash_selected": {
      const s = st();
      s.stashes = [{ index: 0, oid: fakeOid(`stash:${Date.now()}`), message: `On ${s.branch}: ${String(args.message ?? "WIP")}`, date: "now" },
        ...s.stashes.map((x) => ({ ...x, index: x.index + 1 }))];
      gitLog("git stash push --include-untracked");
      return null;
    }
    case "do_stash_pop":
    case "do_stash_drop": {
      const s = st();
      const idx = Number(args.index ?? 0);
      s.stashes = s.stashes.filter((x) => x.index !== idx).map((x, i) => ({ ...x, index: i }));
      gitLog(`git stash ${cmd === "do_stash_pop" ? "pop" : "drop"} stash@{${idx}}`);
      return null;
    }
    case "do_pop_stash_with_index": return true;
    case "do_checkout": {
      const s = st();
      const b = String(args.branch ?? s.branch);
      gitLog(`git checkout ${b}`, `Switched to branch '${b}'`);
      return null;
    }
    case "do_open_worktree": return null;

    // --- Сеть ---
    case "do_fetch":
    case "do_fetch_all":
      await network("fetch", `git fetch --tags ${cmd === "do_fetch_all" ? "--all" : String(args.remote ?? "origin")}`, [
        "remote: Enumerating objects: 12, done.",
        "remote: Counting objects: 100% (12/12), done.",
        "Unpacking objects: 100% (7/7), 1.84 KiB | 1.84 MiB/s, done.",
      ]);
      return "";
    case "do_pull":
      await network("pull", `git fetch --tags ${String((args.target as Args | undefined)?.remote ?? "origin")}`, ["From github.com:example-dev/gitstream", "Already up to date."]);
      pushRejected = false;
      return { status: "complete", details: "Already up to date.", stash_oid: null };
    case "do_restore_pull_stash": return { status: "restored", details: "", stash_oid: null };
    case "do_push":
    case "do_push_branch":
    case "do_push_tag":
    case "do_push_force_lease":
    case "do_delete_remote_branch": {
      const remote = String(args.remote ?? "origin");
      if (cmd === "do_push" && mockFlags.pushReject) {
        await sleep(700);
        pushRejected = true;
        const msg = `To github.com:example-dev/gitstream.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'github.com:example-dev/gitstream.git'\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally. This is usually caused by another repository pushing to\nhint: the same ref. If you want to integrate the remote changes, use\nhint: 'git pull' before pushing again.`;
        gitLog(`git push ${remote} main`, msg, false);
        throw msg;
      }
      await network("push", `git push ${remote}`, [
        "Enumerating objects: 9, done.",
        "Writing objects: 100% (5/5), 1.12 KiB | 1.12 MiB/s, done.",
        `To github.com:example-dev/gitstream.git\n   ${headCommit(st())?.short_oid ?? "0000000"}..${headCommit(st())?.short_oid ?? "0000000"}  main -> main`,
      ]);
      pushRejected = false;
      return "";
    }
    case "do_diagnose_sync": return pushRejected ? situationFixture(st()) : null;

    // --- Прочие мутации: успех без изменений ---
    case "do_rebase":
    case "do_merge":
    case "do_reword_commit":
      gitLog(`git ${cmd.replace("do_", "").replace("_commit", "")}`);
      return "";
    case "do_reset":
    case "do_revert":
    case "do_cherry_pick":
    case "do_create_branch":
    case "do_rename_branch":
    case "do_delete_branch":
    case "do_create_tag":
    case "do_delete_tag":
    case "do_stash_apply":
    case "do_checkout_remote":
    case "do_squash":
    case "do_accept_ours":
    case "do_accept_theirs":
    case "do_op_abort":
    case "do_op_continue":
    case "do_save_conflict_document":
    case "add_remote":
    case "remove_remote":
    case "rename_remote":
    case "set_remote_url":
    case "set_branch_upstream":
      gitLog(`git ${cmd.replace(/^do_/, "").replace(/_/g, "-")}`);
      return null;
  }
  if (cmd.startsWith("plugin:")) return null;
  console.warn(`[mockTauri] unknown command: ${cmd}`, args);
  return null;
}

function readParams() {
  const p = new URLSearchParams(window.location.search);
  const lang = p.get("lang");
  if (lang === "ru" || lang === "en") settings.language = lang;
  if (p.get("mockPush") === "reject") mockFlags.pushReject = true;
  return p;
}

function seedStorage(params: URLSearchParams) {
  if (params.get("mockKeepStorage") === "1") return;
  try {
    const treeFixture = params.get("mockTree") === "nested" ? nestedRepoTreeFixture() : repoTreeFixture();
    localStorage.setItem("gitstream:repo-tree", JSON.stringify(treeFixture));
    localStorage.setItem("gitstream:repo-tree-next-id", "100");
    localStorage.setItem("gitstream:last-repo-path", GITSTREAM_PATH);
    // Тема Default-скина живёт в своём ключе (useTheme), а не в ?variant:
    // ?theme=<mode> задаёт её явно, иначе для skin=default берём variant.
    const theme = params.get("theme");
    const variant = params.get("variant");
    if (theme) localStorage.setItem("gitstream-theme", theme);
    else if ((params.get("skin") ?? "default") === "default" && (variant === "light" || variant === "dark")) {
      localStorage.setItem("gitstream-theme", variant);
    }
  } catch {
    /* storage недоступен */
  }
}

export function installMockTauri() {
  const w = window as unknown as Record<string, unknown>;
  const params = readParams();
  const imported = sessionStorage.getItem("mockSettingsImport");
  if (imported) settings = JSON.parse(imported).settings;
  else seedStorage(params);
  installMockMail(params);
  w.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Args) => handle(cmd, args ?? {}),
    transformCallback,
    unregisterCallback: (id: number) => callbacks.delete(id),
    runCallback: (id: number, data: unknown) => callbacks.get(id)?.(data),
    callbacks,
    convertFileSrc: (p: string, protocol = "asset") => `${protocol}://localhost/${encodeURIComponent(p)}`,
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    plugins: { path: { sep: "/", delimiter: ":" } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event: string, id: number) => callbacks.delete(id),
  };
  w.__GITSTREAM_MOCK__ = { marker: MOCK_MARKER, flags: mockFlags, emit: emitMockEvent, repos };
  console.info(`[mockTauri] installed (${MOCK_MARKER})`);
  startScenario(params, mockFlags);
}
