import type { FileChange, LibraStatusData } from "./types";

/** Normalise a renamed entry (string "a -> b" or {from,to}) to {from,to}. */
function renamePair(entry: string | { from: string; to: string }): { from: string; to: string } {
  if (typeof entry === "string") {
    // Split on the FIRST " -> " only so paths that themselves contain "->"
    // are not mangled.
    const i = entry.indexOf(" -> ");
    if (i >= 0) {
      return { from: entry.slice(0, i).trim(), to: entry.slice(i + 4).trim() };
    }
    return { from: entry, to: entry };
  }
  return entry;
}

/**
 * Flatten Libra's grouped status payload into two ordered, render-friendly
 * lists: staged changes (in the index) and unstaged changes (working tree +
 * untracked files).
 */
export function normalizeStatus(status: LibraStatusData): {
  staged: FileChange[];
  unstaged: FileChange[];
} {
  const staged: FileChange[] = [];
  const unstaged: FileChange[] = [];

  for (const p of status.staged?.new ?? []) staged.push({ path: p, kind: "new", staged: true });
  for (const p of status.staged?.modified ?? []) staged.push({ path: p, kind: "modified", staged: true });
  for (const p of status.staged?.deleted ?? []) staged.push({ path: p, kind: "deleted", staged: true });
  for (const r of status.staged?.renamed ?? []) {
    const { from, to } = renamePair(r);
    staged.push({ path: to, from, kind: "renamed", staged: true });
  }

  for (const p of status.unstaged?.modified ?? []) unstaged.push({ path: p, kind: "modified", staged: false });
  for (const p of status.unstaged?.deleted ?? []) unstaged.push({ path: p, kind: "deleted", staged: false });
  for (const r of status.unstaged?.renamed ?? []) {
    const { from, to } = renamePair(r);
    unstaged.push({ path: to, from, kind: "renamed", staged: false });
  }
  for (const p of status.untracked ?? []) unstaged.push({ path: p, kind: "untracked", staged: false });

  staged.sort(byPath);
  unstaged.sort(byPath);
  return { staged, unstaged };
}

function byPath(a: FileChange, b: FileChange): number {
  return a.path.localeCompare(b.path);
}

/** Total number of changed entries (for the status bar). */
export function dirtyCount(status: LibraStatusData): number {
  const { staged, unstaged } = normalizeStatus(status);
  return staged.length + unstaged.length;
}
