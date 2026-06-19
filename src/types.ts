/**
 * TypeScript shapes for the JSON that the `libra` CLI emits with `--json`.
 *
 * Every successful command returns the envelope `{ command, data, ok: true }`.
 * Every failed command returns `{ ok: false, error_code, category, exit_code,
 * severity, message }`. These types intentionally cover only the fields the
 * plugin reads — Libra may add more, so parsing stays tolerant.
 */

/** Success envelope shared by all `libra --json` commands. */
export interface LibraEnvelope<T> {
  command: string;
  data: T;
  ok: true;
}

/** Error envelope emitted on a non-zero exit (also via `Error-Code:` on stderr). */
export interface LibraErrorEnvelope {
  ok: false;
  error_code?: string;
  category?: string;
  exit_code?: number;
  severity?: string;
  message: string;
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

export interface LibraStatusUpstream {
  ahead: number | null;
  behind: number | null;
  gone: boolean;
  remote_ref: string | null;
}

export interface LibraStatusData {
  has_commits: boolean;
  head: { name: string; type: string } | null;
  ignored: string[];
  is_clean: boolean;
  staged: {
    deleted: string[];
    modified: string[];
    new: string[];
    renamed: Array<string | { from: string; to: string }>;
  };
  unstaged: {
    deleted: string[];
    modified: string[];
    renamed: Array<string | { from: string; to: string }>;
  };
  untracked: string[];
  upstream: LibraStatusUpstream | null;
}

/** A single change row, normalised for rendering in the source-control view. */
export type ChangeKind = "new" | "modified" | "deleted" | "renamed" | "untracked";

export interface FileChange {
  path: string;
  /** Original path for renames. */
  from?: string;
  kind: ChangeKind;
  staged: boolean;
}

// ---------------------------------------------------------------------------
// log
// ---------------------------------------------------------------------------

export interface LibraCommitFile {
  path: string;
  status: string;
}

export interface LibraCommit {
  hash: string;
  short_hash: string;
  subject: string;
  body: string;
  author_name: string;
  author_email: string;
  author_date: string;
  committer_name: string;
  committer_email: string;
  committer_date: string;
  parents: string[];
  refs: string[];
  files?: LibraCommitFile[];
}

export interface LibraLogData {
  commits: LibraCommit[];
  total: number | null;
}

// ---------------------------------------------------------------------------
// branch
// ---------------------------------------------------------------------------

export interface LibraBranch {
  name: string;
  commit: string;
  current: boolean;
  upstream?: string | null;
}

export interface LibraBranchData {
  action: string;
  branches: LibraBranch[];
}

// ---------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------

export interface LibraDiffHunk {
  lines: string[];
  new_lines: number;
  new_start: number;
  old_lines: number;
  old_start: number;
}

export interface LibraDiffFile {
  path: string;
  status: string;
  insertions: number;
  deletions: number;
  hunks: LibraDiffHunk[];
}

export interface LibraDiffData {
  files: LibraDiffFile[];
  files_changed: number;
  total_insertions: number;
  total_deletions: number;
  old_ref: string;
  new_ref: string;
}

// ---------------------------------------------------------------------------
// usage (libra usage report)
// ---------------------------------------------------------------------------

export interface LibraUsageRow {
  // Field names vary by `--by` grouping; keep it open and read defensively.
  [key: string]: unknown;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cost_usd?: number;
  requests?: number;
}

// ---------------------------------------------------------------------------
// automation
// ---------------------------------------------------------------------------

export interface LibraAutomationRule {
  name: string;
  [key: string]: unknown;
}
