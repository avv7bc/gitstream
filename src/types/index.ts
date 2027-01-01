export type FileState =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "conflicted"
  | "untracked"
  // Синтетическое состояние (только на фронте) для режима "Show all files":
  // tracked-файлы без изменений. Backend такого не присылает.
  | "unchanged";

export type StagedState = "staged" | "unstaged" | "partial" | "unchanged";

export interface FileStatus {
  path: string;
  state: FileState;
  staged: StagedState;
  worktree_state?: FileState;
  original_path?: string;
}

// --- Sync Assistant (распознавание git-проблем) ---
// id определяет действие, которое выполнит useSync.applyRemedy.
export type RemedyId = "push_force_lease" | "pull_rebase" | "pull_merge" | "fetch";

export interface Remedy {
  id: RemedyId;
  danger: "safe" | "caution" | "danger";
  recommended: boolean;
}

export interface Situation {
  // "diverged_rewrite" — локальный коммит переписан (amend), безопасен force-with-lease;
  // "diverged" — на обеих сторонах свои коммиты, нужен pull.
  id: "diverged_rewrite" | "diverged";
  severity: "info" | "warn" | "danger";
  ahead: number;
  behind: number;
  branch: string;
  target_ref: string;
  remedies: Remedy[];
}

export interface CommitInfo {
  oid: string;
  short_oid: string;
  message: string;
  author: string;
  author_email: string;
  date: string;
  parents: string[];
  refs: RefLabel[];
  column: number;
  lines: GraphLine[];
  unpushed: boolean;
}

export interface RefLabel {
  name: string;
  kind: "local-branch" | "remote-branch" | "tag" | "head" | "stash" | "current-branch";
}

export interface GraphLine {
  from_column: number;
  to_column: number;
  color: number;
  style: "straight" | "merge-left" | "merge-right" | "fork" | "tip";
}

export interface BranchWorktreeDeletion {
  path: string;
  head: string;
  files: string[];
  unmerged: boolean;
}

export interface BranchWorktree {
  path: string;
  dirty: boolean | null;
}

export interface BranchInfo {
  worktree?: BranchWorktree | null;
  name: string;
  is_remote: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  is_current: boolean;
  author: string | null;
}

export interface TagInfo {
  name: string;
  oid: string;
  message: string | null;
}

export type TagSyncState = "synced" | "diverged" | "local_only" | "remote_only";

export interface TagSyncStatus {
  name: string;
  status: TagSyncState;
}

export type StashPreviewMode = "saved" | "staged" | "unstaged" | "head" | "selected";

export interface StashEntry {
  index: number;
  oid: string;
  message: string;
  date: string;
}
export interface BlameLine {
  oid: string;
  short_oid: string;
  author: string;
  author_time: number;
  summary: string;
  line_no: number;
  content: string;
}

export interface RemoteInfo {
  name: string;
  url: string;
}

export interface DiffLine {
  kind: "context" | "added" | "removed";
  old_lineno: number | null;
  new_lineno: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
  raw: string;
}

export interface CommitFile {
  path: string;
  state: FileState;
  original_path?: string;
  insertions: number;
  deletions: number;
  binary: boolean;
}

export interface FileDiff {
  path: string;
  hunks: DiffHunk[];
  insertions: number;
  deletions: number;
  header: string;
  binary: boolean;
  old_image: string | null;
  new_image: string | null;
  byte_size: number | null;
}

export type LineOp = "stage" | "unstage" | "discard";

export interface LineHunkSelection {
  raw: string;
  selected: number[];
}

export type DiffMode = "unified" | "side-by-side";

export interface RepoInfo {
  path: string;
  current_branch: string;
  head_oid: string;
}

export interface RepoPathCheck {
  exists: boolean;
  is_git_repo: boolean;
  display_name: string;
}

export interface AuthorStat {
  name: string;
  email: string;
  commits: number;
  insertions: number;
  deletions: number;
  active_days: number;
  first_date: string;
  last_date: string;
}

export interface MonthEntry {
  month: string;
  commits: number;
}

export interface DayEntry {
  date: string;
  count: number;
}

export interface RepoStats {
  total_commits: number;
  total_insertions: number;
  total_deletions: number;
  first_commit_date: string;
  last_commit_date: string;
  active_days: number;
  total_authors: number;
  authors: AuthorStat[];
  by_weekday: number[];
  by_hour: number[];
  by_month: MonthEntry[];
  by_day: DayEntry[];
}

/** Как установлен GitStream — определяет способ автообновления. */
export type InstallKind = "appimage" | "deb" | "rpm" | "manual";

export interface UpdateInfo {
  version: string;
  release_url: string;
  install_kind: InstallKind;
  /** Релиз опубликован, но файл для автообновления ещё выкладывается. */
  assets_pending: boolean;
}

/** Ход загрузки обновления (событие `update_progress`), в байтах. */
export interface UpdateProgress {
  done: number;
  total: number;
}
