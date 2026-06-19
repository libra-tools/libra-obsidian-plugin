import { execFile, spawn, type ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type {
  LibraAutomationRule,
  LibraBranchData,
  LibraDiffData,
  LibraLogData,
  LibraStatusData,
  LibraUsageRow,
} from "./types";

/** Error thrown when a libra invocation fails, carrying Libra's stable code. */
export class LibraError extends Error {
  errorCode?: string;
  exitCode?: number;
  stderr?: string;

  constructor(message: string, opts: { errorCode?: string; exitCode?: number; stderr?: string } = {}) {
    super(message);
    this.name = "LibraError";
    this.errorCode = opts.errorCode;
    this.exitCode = opts.exitCode;
    this.stderr = opts.stderr;
  }
}

interface RawResult {
  stdout: string;
  stderr: string;
  code: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 64 * 1024 * 1024; // 64 MiB — logs/diffs can be large

/**
 * Thin wrapper around the `libra` CLI. All git-style operations shell out to
 * the binary with `--json=compact` and parse the `{ command, data, ok }`
 * envelope. The working directory is always the repository root.
 */
export class LibraClient {
  /** Caller-configured path (may be empty → resolve from PATH/known dirs). */
  private configuredPath: string;
  /** Resolved, verified path; cached after the first successful resolution. */
  private resolvedPath: string | null = null;
  /** Repository root used as cwd for every invocation. */
  repoRoot: string;

  constructor(configuredPath: string, repoRoot: string) {
    this.configuredPath = configuredPath?.trim() || "";
    this.repoRoot = repoRoot;
  }

  setConfiguredPath(p: string): void {
    const next = p?.trim() || "";
    if (next !== this.configuredPath) {
      this.configuredPath = next;
      this.resolvedPath = null; // force re-resolution
    }
  }

  setRepoRoot(root: string): void {
    this.repoRoot = root;
  }

  /**
   * Find a runnable `libra` binary. GUI launches (especially on macOS/Linux)
   * often inherit a minimal PATH that omits `~/.libra/bin`, so we fall back to
   * the canonical install locations before giving up.
   */
  resolveBinary(): string {
    if (this.resolvedPath) return this.resolvedPath;

    const candidates: string[] = [];
    if (this.configuredPath) candidates.push(this.configuredPath);
    // Bare name first so a PATH-resolved binary wins when available.
    candidates.push("libra");
    const home = os.homedir();
    candidates.push(
      path.join(home, ".libra", "bin", "libra"),
      "/usr/local/bin/libra",
      "/opt/homebrew/bin/libra",
      "/usr/bin/libra"
    );
    if (process.platform === "win32") {
      candidates.push(
        path.join(home, ".libra", "bin", "libra.exe"),
        "libra.exe"
      );
    }

    for (const c of candidates) {
      // A bare command name is left for the OS PATH resolver to handle.
      if (c === "libra" || c === "libra.exe") {
        this.resolvedPath = c;
        return c;
      }
      try {
        if (fs.existsSync(c)) {
          this.resolvedPath = c;
          return c;
        }
      } catch {
        /* ignore */
      }
    }
    // Last resort: trust PATH.
    this.resolvedPath = "libra";
    return this.resolvedPath;
  }

  /** Spawn the binary and resolve with stdout/stderr/exit-code (never rejects on non-zero). */
  private exec(args: string[], opts: { timeout?: number; cwd?: string } = {}): Promise<RawResult> {
    const bin = this.resolveBinary();
    const env = {
      ...process.env,
      NO_COLOR: "1",
      LIBRA_PAGER: "cat",
      // Ensure ~/.libra/bin is reachable for any libra-invoked subprocesses.
      PATH: `${process.env.PATH ?? ""}${path.delimiter}${path.join(os.homedir(), ".libra", "bin")}`,
    };
    return new Promise((resolve) => {
      execFile(
        bin,
        args,
        {
          cwd: opts.cwd ?? this.repoRoot,
          env,
          timeout: opts.timeout ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: MAX_BUFFER,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          const code =
            err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number"
              ? ((err as unknown as { code: number }).code)
              : err
                ? 1
                : 0;
          // ENOENT etc. surface as an err with a string code; encode it in stderr.
          const extra = err && typeof (err as NodeJS.ErrnoException).code === "string"
            ? `${(err as NodeJS.ErrnoException).code}: ${err.message}`
            : "";
          resolve({
            stdout: stdout?.toString() ?? "",
            stderr: (stderr?.toString() ?? "") + (extra ? `\n${extra}` : ""),
            code,
          });
        }
      );
    });
  }

  /** Run a command and return raw stdout text, throwing LibraError on failure. */
  async runText(args: string[], opts: { timeout?: number } = {}): Promise<string> {
    const res = await this.exec(args, opts);
    if (res.code !== 0) {
      throw this.toError(res);
    }
    return res.stdout;
  }

  /**
   * Run a command with `--json=compact` and return the parsed `data` payload.
   * The JSON flag is passed in the global position (before the subcommand),
   * which Libra accepts for every command.
   */
  async runJson<T>(args: string[], opts: { timeout?: number } = {}): Promise<T> {
    const res = await this.exec(["--json=compact", ...args], opts);
    const parsed = extractJson(res.stdout) ?? extractJson(res.stderr);

    if (parsed && parsed.ok === false) {
      throw new LibraError(String(parsed.message ?? "libra command failed"), {
        errorCode: parsed.error_code,
        exitCode: typeof parsed.exit_code === "number" ? parsed.exit_code : res.code,
        stderr: res.stderr,
      });
    }
    if (res.code !== 0) {
      throw this.toError(res);
    }
    if (parsed && parsed.ok === true && "data" in parsed) {
      return parsed.data as T;
    }
    // Some commands succeed with no JSON body; return an empty object.
    if (parsed) return parsed as unknown as T;
    throw new LibraError(
      `Could not parse JSON from \`libra ${args.join(" ")}\`.`,
      { exitCode: res.code, stderr: res.stderr || res.stdout }
    );
  }

  private toError(res: RawResult): LibraError {
    const parsed = extractJson(res.stderr) ?? extractJson(res.stdout);
    if (parsed && parsed.message) {
      return new LibraError(String(parsed.message), {
        errorCode: parsed.error_code,
        exitCode: typeof parsed.exit_code === "number" ? parsed.exit_code : res.code,
        stderr: res.stderr,
      });
    }
    const firstLine = (res.stderr || res.stdout).split("\n").map((l) => l.trim()).find(Boolean);
    return new LibraError(firstLine || `libra exited with code ${res.code}`, {
      exitCode: res.code,
      stderr: res.stderr,
    });
  }

  // ---------------------------------------------------------------------------
  // Read commands
  // ---------------------------------------------------------------------------

  async version(): Promise<string> {
    const out = await this.runText(["--version"]);
    return out.trim();
  }

  status(): Promise<LibraStatusData> {
    return this.runJson<LibraStatusData>(["status"]);
  }

  log(opts: { limit?: number; file?: string } = {}): Promise<LibraLogData> {
    const args = ["log"];
    if (opts.limit) args.push("-n", String(opts.limit));
    if (opts.file) args.push("--", opts.file);
    return this.runJson<LibraLogData>(args);
  }

  branchList(): Promise<LibraBranchData> {
    return this.runJson<LibraBranchData>(["branch"]);
  }

  /** Diff of the working tree (optionally one file); `staged` shows index vs HEAD. */
  diff(opts: { file?: string; staged?: boolean } = {}): Promise<LibraDiffData> {
    const args = ["diff"];
    if (opts.staged) args.push("--staged");
    if (opts.file) args.push("--", opts.file);
    return this.runJson<LibraDiffData>(args);
  }

  /**
   * Diff that a single commit introduced: `diff --old <parent> --new <rev>`.
   * (`libra` has no `HEAD~1` revision syntax and `show --json` carries no
   * hunks, so we diff against the real parent hash.)
   */
  diffRevs(oldRev: string, newRev: string): Promise<LibraDiffData> {
    return this.runJson<LibraDiffData>(["diff", "--old", oldRev, "--new", newRev]);
  }

  /** Human-readable blame output for display in a text modal. */
  blameText(file: string): Promise<string> {
    return this.runText(["blame", "--", file]);
  }

  remoteVerbose(): Promise<string> {
    return this.runText(["remote", "-v"]);
  }

  // ---------------------------------------------------------------------------
  // Write commands
  // ---------------------------------------------------------------------------

  add(paths: string[]): Promise<unknown> {
    if (paths.length === 0) return Promise.resolve({});
    return this.runJson(["add", "--", ...paths]);
  }

  addAll(): Promise<unknown> {
    return this.runJson(["add", "-A"]);
  }

  /** Unstage a path (move from index back to working tree). */
  unstage(paths: string[]): Promise<unknown> {
    if (paths.length === 0) return Promise.resolve({});
    return this.runJson(["restore", "--staged", "--", ...paths]);
  }

  /** Discard working-tree changes for a path (destructive). */
  discard(paths: string[]): Promise<unknown> {
    if (paths.length === 0) return Promise.resolve({});
    return this.runJson(["restore", "--", ...paths]);
  }

  commit(message: string, opts: { all?: boolean } = {}): Promise<unknown> {
    const args = ["commit", "-m", message];
    if (opts.all) args.push("-a");
    return this.runJson(args);
  }

  push(): Promise<unknown> {
    return this.runJson(["push"], { timeout: 600_000 });
  }

  pull(): Promise<unknown> {
    return this.runJson(["pull"], { timeout: 600_000 });
  }

  fetch(opts: { all?: boolean } = {}): Promise<unknown> {
    const args = ["fetch"];
    if (opts.all) args.push("--all");
    return this.runJson(args, { timeout: 600_000 });
  }

  switchBranch(name: string): Promise<unknown> {
    return this.runJson(["switch", "--", name]);
  }

  createBranch(name: string): Promise<unknown> {
    // `switch -c <name>` creates and switches.
    return this.runJson(["switch", "-c", name]);
  }

  init(): Promise<unknown> {
    return this.runJson(["init"]);
  }

  // ---------------------------------------------------------------------------
  // AI-native commands
  // ---------------------------------------------------------------------------

  usageReport(opts: { by?: string; since?: string } = {}): Promise<{ rows?: LibraUsageRow[] } & Record<string, unknown>> {
    const args = ["usage", "report"];
    if (opts.by) args.push("--by", opts.by);
    if (opts.since) args.push("--since", opts.since);
    return this.runJson(args);
  }

  automationList(): Promise<{ rules?: LibraAutomationRule[] } & Record<string, unknown>> {
    return this.runJson(["automation", "list"]);
  }

  automationRun(opts: { rule?: string; live?: boolean } = {}): Promise<unknown> {
    const args = ["automation", "run"];
    if (opts.rule) args.push("--rule", opts.rule);
    if (opts.live) args.push("--live");
    return this.runJson(args, { timeout: 600_000 });
  }

  publishStatus(): Promise<unknown> {
    return this.runJson(["publish", "status"]);
  }

  // ---------------------------------------------------------------------------
  // Long-running: libra code --web
  // ---------------------------------------------------------------------------

  /**
   * Spawn `libra code --web` as a detached-from-our-IO child. Returns the
   * ChildProcess so the caller can track and kill it. stdout/stderr are piped
   * so the caller can observe startup and surface failures.
   */
  spawnCodeWeb(opts: {
    host: string;
    port: number;
    provider?: string;
    model?: string;
    envFile?: string;
  }): ChildProcess {
    const bin = this.resolveBinary();
    const args = ["code", "--web", "--host", opts.host, "--port", String(opts.port), "--repo", this.repoRoot];
    if (opts.provider) args.push("--provider", opts.provider);
    if (opts.model) args.push("--model", opts.model);
    if (opts.envFile) args.push("--env-file", opts.envFile);

    const env = {
      ...process.env,
      NO_COLOR: "1",
      PATH: `${process.env.PATH ?? ""}${path.delimiter}${path.join(os.homedir(), ".libra", "bin")}`,
    };

    return spawn(bin, args, {
      cwd: this.repoRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }
}

/**
 * Extract the first valid top-level JSON object from a blob of text. Libra
 * prints a single envelope, but stderr can be interleaved with log lines, so
 * we scan for a balanced `{ ... }` rather than assuming the whole string parses.
 */
function extractJson(text: string): (Record<string, unknown> & { ok?: boolean; data?: unknown; message?: unknown; error_code?: string; exit_code?: number }) | null {
  if (!text) return null;
  const trimmed = text.trim();
  // Fast path: the whole output is one JSON object.
  try {
    const v = JSON.parse(trimmed);
    if (v && typeof v === "object") return v;
  } catch {
    /* fall through to scanning */
  }
  // Scan for the last balanced object (the result envelope is usually last).
  const start = trimmed.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let objStart = -1;
  let best: string | null = null;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && objStart >= 0) {
        best = trimmed.slice(objStart, i + 1);
      }
    }
  }
  if (best) {
    try {
      const v = JSON.parse(best);
      if (v && typeof v === "object") return v;
    } catch {
      /* ignore */
    }
  }
  return null;
}
