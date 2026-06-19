import { FileSystemAdapter, type App } from "obsidian";
import * as fs from "fs";
import * as path from "path";

/**
 * Result of locating the Libra repository that contains the vault.
 */
export interface RepoLocation {
  /** Absolute path of the vault folder on disk. */
  vaultPath: string;
  /** Absolute path of the repository root (the dir holding `.libra`), or null. */
  repoRoot: string | null;
  /** True when a `.libra` directory or pointer file was found. */
  isRepo: boolean;
}

/**
 * Returns the vault's absolute path, or null on platforms without a real
 * filesystem (mobile). The plugin is desktop-only, so this is normally set.
 */
export function getVaultPath(app: App): string | null {
  const adapter = app.vault.adapter;
  if (adapter instanceof FileSystemAdapter) {
    return adapter.getBasePath();
  }
  return null;
}

/**
 * Walk upward from `startDir` looking for a `.libra` entry. Libra stores its
 * metadata in a `.libra/` directory; when a repo is created with
 * `--separate-libra-dir`, `.libra` is instead a small pointer *file*. Either
 * one marks a repository root, so we accept both.
 */
export function findRepoRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  // Guard against symlink loops / unbounded walks.
  for (let i = 0; i < 64; i++) {
    const marker = path.join(dir, ".libra");
    try {
      if (fs.existsSync(marker)) {
        return dir;
      }
    } catch {
      // ignore permission errors and keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) break; // reached filesystem root
    dir = parent;
  }
  return null;
}

/** Resolve the repository location for the current vault. */
export function locateRepo(app: App): RepoLocation {
  const vaultPath = getVaultPath(app);
  if (!vaultPath) {
    return { vaultPath: "", repoRoot: null, isRepo: false };
  }
  const repoRoot = findRepoRoot(vaultPath);
  return { vaultPath, repoRoot, isRepo: repoRoot !== null };
}

/**
 * Convert an absolute file path to a path relative to the repository root,
 * using POSIX separators (Libra/Git pathspecs are forward-slash based).
 * Returns null if the file is outside the repo.
 */
export function toRepoRelative(repoRoot: string, absPath: string): string | null {
  const rel = path.relative(repoRoot, absPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}
