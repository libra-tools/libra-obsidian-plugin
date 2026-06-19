import {
  Notice,
  Plugin,
  TFile,
  type WorkspaceLeaf,
} from "obsidian";
import type { ChildProcess } from "child_process";
import * as path from "path";

import {
  BRAND,
  ICON_PLUGIN,
  VIEW_TYPE_CODE,
  VIEW_TYPE_HISTORY,
  VIEW_TYPE_SOURCE_CONTROL,
} from "./constants";
import { LibraClient, LibraError } from "./libraClient";
import { BranchSuggestModal, ConfirmModal, TextInputModal, TextModal } from "./modals";
import { DiffModal } from "./diffModal";
import { locateRepo, toRepoRelative, type RepoLocation } from "./repo";
import { DEFAULT_SETTINGS, LibraSettingTab, type LibraPluginSettings } from "./settings";
import { dirtyCount } from "./status";
import { waitForPort } from "./wait";
import { CodeView } from "./views/codeView";
import { HistoryView } from "./views/historyView";
import { SourceControlView } from "./views/sourceControlView";

type ViewKind = "source" | "history" | "code";

interface CodeServer {
  proc: ChildProcess;
  host: string;
  port: number;
  url: string;
  /** Flips true once the web server accepts connections. */
  ready: boolean;
}

export default class LibraPlugin extends Plugin {
  settings!: LibraPluginSettings;
  repo: RepoLocation = { vaultPath: "", repoRoot: null, isRepo: false };
  client: LibraClient | null = null;

  private statusBarEl: HTMLElement | null = null;
  private refreshListeners = new Set<() => void>();
  private codeStatusListeners = new Set<() => void>();
  private codeServer: CodeServer | null = null;

  private fileChangeTimer: number | null = null;
  private autoRefreshTimer: number | null = null;
  private autoCommitTimer: number | null = null;

  /**
   * Serialises every mutating libra operation so manual commit/push/pull,
   * Sync, and auto-commit can never run concurrently against the same repo.
   */
  private opLock: Promise<unknown> = Promise.resolve();
  private pendingMutations = 0;

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async onload(): Promise<void> {
    await this.loadSettings();
    this.detectRepo();

    this.registerView(VIEW_TYPE_SOURCE_CONTROL, (leaf: WorkspaceLeaf) => new SourceControlView(leaf, this));
    this.registerView(VIEW_TYPE_HISTORY, (leaf: WorkspaceLeaf) => new HistoryView(leaf, this));
    this.registerView(VIEW_TYPE_CODE, (leaf: WorkspaceLeaf) => new CodeView(leaf, this));

    this.addRibbonIcon(ICON_PLUGIN, `${BRAND}: Source Control`, () => void this.activateView("source"));

    if (this.settings.showStatusBar) {
      this.statusBarEl = this.addStatusBarItem();
      this.statusBarEl.addClass("libra-statusbar");
      this.statusBarEl.onClickEvent(() => void this.activateView("source"));
    }

    this.addSettingTab(new LibraSettingTab(this.app, this));
    this.registerCommands();
    this.registerVaultEvents();

    this.app.workspace.onLayoutReady(() => {
      this.restartTimers();
      void this.refresh();
    });
  }

  onunload(): void {
    this.clearTimers();
    this.stopCodeServer(true);
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    if (this.client) this.client.setConfiguredPath(this.settings.libraPath);
  }

  // ---------------------------------------------------------------------------
  // Repo detection & refresh
  // ---------------------------------------------------------------------------

  private detectRepo(): void {
    this.repo = locateRepo(this.app);
    if (this.repo.isRepo && this.repo.repoRoot) {
      if (this.client) {
        this.client.setRepoRoot(this.repo.repoRoot);
        this.client.setConfiguredPath(this.settings.libraPath);
      } else {
        this.client = new LibraClient(this.settings.libraPath, this.repo.repoRoot);
      }
    } else {
      this.client = null;
    }
  }

  /** Re-detect the repo, notify all views, and update the status bar. */
  async refresh(): Promise<void> {
    this.detectRepo();
    this.emitRefresh();
    await this.refreshStatusBar();
  }

  onRefresh(cb: () => void): () => void {
    this.refreshListeners.add(cb);
    return () => this.refreshListeners.delete(cb);
  }

  private emitRefresh(): void {
    for (const cb of this.refreshListeners) {
      try {
        cb();
      } catch (e) {
        console.error("Libra: refresh listener failed", e);
      }
    }
  }

  onCodeStatus(cb: () => void): () => void {
    this.codeStatusListeners.add(cb);
    return () => this.codeStatusListeners.delete(cb);
  }

  private emitCodeStatus(): void {
    for (const cb of this.codeStatusListeners) {
      try {
        cb();
      } catch (e) {
        console.error("Libra: code-status listener failed", e);
      }
    }
  }

  async refreshStatusBar(): Promise<void> {
    if (!this.statusBarEl) return;
    if (!this.repo.isRepo || !this.client) {
      this.statusBarEl.setText("");
      this.statusBarEl.setAttribute("aria-label", "No Libra repository");
      return;
    }
    try {
      const status = await this.client.status();
      const branch = status.head?.name ?? "(detached)";
      const dirty = dirtyCount(status);
      const up = status.upstream;
      const ahead = up?.ahead ?? 0;
      const behind = up?.behind ?? 0;
      const parts = [`⎇ ${branch}`];
      if (dirty > 0) parts.push(`●${dirty}`);
      if (ahead) parts.push(`↑${ahead}`);
      if (behind) parts.push(`↓${behind}`);
      this.statusBarEl.setText(parts.join(" "));
      this.statusBarEl.setAttribute("aria-label", `${BRAND}: ${dirty} change(s) on ${branch}`);
    } catch (e) {
      this.statusBarEl.setText("⎇ libra");
      this.statusBarEl.setAttribute("aria-label", `Libra status error: ${errMsg(e)}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Commands & events
  // ---------------------------------------------------------------------------

  private registerCommands(): void {
    this.addCommand({ id: "open-source-control", name: "Open source control", callback: () => void this.activateView("source") });
    this.addCommand({ id: "open-history", name: "Open commit history", callback: () => void this.activateView("history") });
    this.addCommand({ id: "open-code", name: "Open Libra Code (AI)", callback: () => void this.activateView("code") });
    this.addCommand({ id: "refresh", name: "Refresh status", callback: () => void this.refresh() });

    this.addCommand({ id: "commit", name: "Commit…", callback: () => this.commandCommit() });
    this.addCommand({ id: "stage-all", name: "Stage all changes", callback: () => void this.runAction("Stage all", (c) => c.addAll()) });
    this.addCommand({ id: "sync", name: "Sync (pull then push)", callback: () => void this.sync() });
    this.addCommand({ id: "push", name: "Push", callback: () => void this.push() });
    this.addCommand({ id: "pull", name: "Pull", callback: () => void this.pull() });
    this.addCommand({ id: "fetch", name: "Fetch (all remotes)", callback: () => void this.runAction("Fetch", (c) => c.fetch({ all: true })) });

    this.addCommand({ id: "switch-branch", name: "Switch branch", callback: () => void this.switchBranchInteractive() });
    this.addCommand({ id: "create-branch", name: "Create branch", callback: () => this.createBranchInteractive() });

    this.addCommand({
      id: "diff-current-file",
      name: "Diff current file",
      checkCallback: (checking) => this.withActiveRepoFile(checking, (rel) => void this.showFileDiff(rel, false)),
    });
    this.addCommand({
      id: "history-current-file",
      name: "History of current file",
      checkCallback: (checking) => this.withActiveRepoFile(checking, (rel) => void this.showHistoryForFile(rel)),
    });
    this.addCommand({
      id: "blame-current-file",
      name: "Blame current file",
      checkCallback: (checking) => this.withActiveRepoFile(checking, (rel) => void this.blameFile(rel)),
    });

    this.addCommand({ id: "start-code", name: "Start Libra Code server", callback: () => void this.startCodeServer(false) });
    this.addCommand({ id: "stop-code", name: "Stop Libra Code server", callback: () => this.stopCodeServer(false) });
    this.addCommand({ id: "publish-status", name: "Publish: show status", callback: () => void this.publishStatus() });
  }

  private registerVaultEvents(): void {
    const onChange = () => {
      if (!this.settings.refreshOnFileChange) return;
      if (this.fileChangeTimer != null) window.clearTimeout(this.fileChangeTimer);
      this.fileChangeTimer = window.setTimeout(() => void this.refresh(), 1200);
    };
    this.registerEvent(this.app.vault.on("modify", onChange));
    this.registerEvent(this.app.vault.on("create", onChange));
    this.registerEvent(this.app.vault.on("delete", onChange));
    this.registerEvent(this.app.vault.on("rename", onChange));
  }

  restartTimers(): void {
    // Intervals are managed manually (cleared in clearTimers, which onunload
    // calls) rather than via registerInterval — restartTimers runs repeatedly
    // (settings changes), and registerInterval has no de-registration, so
    // re-registering would leak/duplicate stale interval ids.
    this.clearTimers();
    if (this.settings.refreshIntervalSeconds > 0) {
      this.autoRefreshTimer = window.setInterval(
        () => void this.refreshStatusBar(),
        this.settings.refreshIntervalSeconds * 1000
      );
    }
    if (this.settings.autoCommitIntervalMinutes > 0) {
      this.autoCommitTimer = window.setInterval(
        () => void this.autoCommit(),
        this.settings.autoCommitIntervalMinutes * 60 * 1000
      );
    }
  }

  private clearTimers(): void {
    if (this.autoRefreshTimer != null) window.clearInterval(this.autoRefreshTimer);
    if (this.autoCommitTimer != null) window.clearInterval(this.autoCommitTimer);
    if (this.fileChangeTimer != null) window.clearTimeout(this.fileChangeTimer);
    this.autoRefreshTimer = this.autoCommitTimer = this.fileChangeTimer = null;
  }

  // ---------------------------------------------------------------------------
  // View activation
  // ---------------------------------------------------------------------------

  async activateView(kind: ViewKind): Promise<void> {
    const type =
      kind === "source" ? VIEW_TYPE_SOURCE_CONTROL : kind === "history" ? VIEW_TYPE_HISTORY : VIEW_TYPE_CODE;
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(type)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  // ---------------------------------------------------------------------------
  // Action wrapper
  // ---------------------------------------------------------------------------

  /** True while any mutating operation is queued or running. */
  isMutating(): boolean {
    return this.pendingMutations > 0;
  }

  /** Run `fn` after all previously-queued mutations complete (FIFO, serialized). */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    this.pendingMutations++;
    const run = this.opLock.then(fn);
    // Keep the chain alive regardless of this op's outcome, and decrement.
    this.opLock = run.then(
      () => this.pendingMutations--,
      () => this.pendingMutations--
    );
    return run;
  }

  /**
   * Run a libra operation with consistent UX: serialized execution, progress
   * notice, error surfacing via Notice, and an automatic refresh on success.
   */
  async runAction(
    name: string,
    fn: (client: LibraClient) => Promise<unknown>,
    opts: { silentRefresh?: boolean; quiet?: boolean; done?: () => void } = {}
  ): Promise<boolean> {
    if (!this.client) {
      new Notice(`${BRAND}: no repository for this vault.`);
      return false;
    }
    const client = this.client;
    return this.enqueue(async () => {
      const notice = opts.quiet ? null : new Notice(`${BRAND}: ${name}…`, 0);
      try {
        await fn(client);
        notice?.hide();
        if (!opts.quiet) new Notice(`${BRAND}: ${name} ✓`);
        opts.done?.();
        if (!opts.silentRefresh) await this.refresh();
        return true;
      } catch (e) {
        notice?.hide();
        const msg = e instanceof LibraError && e.errorCode ? `${e.message} (${e.errorCode})` : errMsg(e);
        new Notice(`${BRAND}: ${name} failed — ${msg}`, 8000);
        console.error(`Libra: ${name} failed`, e);
        return false;
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Git-style operations
  // ---------------------------------------------------------------------------

  defaultCommitMessage(): string {
    return this.settings.commitMessageTemplate.replace(/\{\{date\}\}/g, new Date().toLocaleString());
  }

  commandCommit(): void {
    if (!this.client) {
      new Notice(`${BRAND}: no repository for this vault.`);
      return;
    }
    new TextInputModal(
      this.app,
      { title: "Commit", placeholder: "Commit message", initial: this.defaultCommitMessage(), cta: "Commit" },
      (msg) => void this.commitWithMessage(msg)
    ).open();
  }

  async commitWithMessage(message: string): Promise<void> {
    await this.runAction("Commit", async (c) => {
      if (this.settings.stageAllOnCommit) await c.addAll();
      await c.commit(message);
    });
  }

  async sync(): Promise<void> {
    // Pull+push run as one serialized unit via runAction's queue, so they
    // cannot interleave with any other mutating operation.
    await this.runAction("Sync", async (c) => {
      if (this.settings.pullBeforePush) await c.pull();
      await c.push();
    });
  }

  async push(): Promise<void> {
    await this.runAction("Push", (c) => c.push());
  }

  async pull(): Promise<void> {
    await this.runAction("Pull", (c) => c.pull());
  }

  private async autoCommit(): Promise<void> {
    // Skip if a manual operation is already queued/running, to avoid piling up.
    if (!this.client || this.isMutating()) return;
    try {
      const status = await this.client.status();
      if (status.is_clean) return;
    } catch {
      return;
    }
    await this.runAction(
      "Auto-commit",
      async (c) => {
        await c.addAll();
        await c.commit(this.defaultCommitMessage());
      },
      { quiet: true }
    );
  }

  async switchBranchInteractive(): Promise<void> {
    if (!this.client) {
      new Notice(`${BRAND}: no repository for this vault.`);
      return;
    }
    try {
      const data = await this.client.branchList();
      const branches = data.branches ?? [];
      if (branches.length === 0) {
        new Notice(`${BRAND}: no branches found.`);
        return;
      }
      new BranchSuggestModal(this.app, branches, (branch) => {
        if (branch.current) return;
        void this.runAction(`Switch to ${branch.name}`, (c) => c.switchBranch(branch.name));
      }).open();
    } catch (e) {
      new Notice(`${BRAND}: ${errMsg(e)}`);
    }
  }

  createBranchInteractive(): void {
    if (!this.client) {
      new Notice(`${BRAND}: no repository for this vault.`);
      return;
    }
    new TextInputModal(
      this.app,
      { title: "Create branch", placeholder: "new-branch-name", cta: "Create & switch" },
      (name) => {
        // `switch -c <name>` passes the name as a flag value; reject anything
        // that could be parsed as an option or is otherwise an invalid ref.
        if (!isValidBranchName(name)) {
          new Notice(`${BRAND}: invalid branch name "${name}".`);
          return;
        }
        void this.runAction(`Create branch ${name}`, (c) => c.createBranch(name));
      }
    ).open();
  }

  async showFileDiff(repoRelPath: string, staged: boolean): Promise<void> {
    if (!this.client) return;
    const title = `${staged ? "Staged diff" : "Diff"} · ${repoRelPath}`;
    new DiffModal(this.app, title, () => this.client!.diff({ file: repoRelPath, staged })).open();
  }

  discardFile(repoRelPath: string): void {
    new ConfirmModal(
      this.app,
      {
        title: "Discard changes?",
        body: `Discard all uncommitted changes to "${repoRelPath}"? This cannot be undone.`,
        cta: "Discard",
      },
      () => void this.runAction(`Discard ${repoRelPath}`, (c) => c.discard([repoRelPath]))
    ).open();
  }

  async showHistoryForFile(repoRelPath: string): Promise<void> {
    await this.activateView("history");
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_HISTORY)[0];
    const view = leaf?.view;
    if (view instanceof HistoryView) {
      await view.showForFile(repoRelPath);
    }
  }

  async blameFile(repoRelPath: string): Promise<void> {
    if (!this.client) return;
    const notice = new Notice(`${BRAND}: blaming ${repoRelPath}…`, 0);
    try {
      const text = await this.client.blameText(repoRelPath);
      notice.hide();
      new TextModal(this.app, `Blame · ${repoRelPath}`, text).open();
    } catch (e) {
      notice.hide();
      new Notice(`${BRAND}: blame failed — ${errMsg(e)}`, 8000);
    }
  }

  async publishStatus(): Promise<void> {
    if (!this.client) {
      new Notice(`${BRAND}: no repository for this vault.`);
      return;
    }
    const notice = new Notice(`${BRAND}: checking publish status…`, 0);
    try {
      const data = await this.client.publishStatus();
      notice.hide();
      new TextModal(this.app, "Publish status", JSON.stringify(data, null, 2)).open();
    } catch (e) {
      notice.hide();
      new Notice(`${BRAND}: publish status failed — ${errMsg(e)}`, 8000);
    }
  }

  async initRepo(): Promise<void> {
    if (!this.repo.vaultPath) {
      new Notice(`${BRAND}: cannot initialize (no filesystem access).`);
      return;
    }
    const tmp = new LibraClient(this.settings.libraPath, this.repo.vaultPath);
    const notice = new Notice(`${BRAND}: initializing repository…`, 0);
    try {
      await tmp.init();
      notice.hide();
      new Notice(`${BRAND}: repository initialized ✓`);
      await this.refresh();
    } catch (e) {
      notice.hide();
      new Notice(`${BRAND}: init failed — ${errMsg(e)}`, 8000);
    }
  }

  async checkInstallation(): Promise<void> {
    const probe = this.client ?? new LibraClient(this.settings.libraPath, this.repo.vaultPath || process.cwd());
    try {
      const v = await probe.version();
      new Notice(`${BRAND}: found ${v}`);
    } catch (e) {
      new Notice(`${BRAND}: libra not found — ${errMsg(e)}`, 10000);
    }
  }

  // ---------------------------------------------------------------------------
  // File path helpers
  // ---------------------------------------------------------------------------

  /** Open a repo-relative file in Obsidian, mapping it back into the vault. */
  async openRepoFile(repoRelPath: string): Promise<void> {
    if (!this.repo.repoRoot || !this.repo.vaultPath) return;
    const abs = path.resolve(this.repo.repoRoot, repoRelPath);
    let vaultRel = path.relative(this.repo.vaultPath, abs);
    if (vaultRel.startsWith("..") || path.isAbsolute(vaultRel)) {
      new Notice(`${BRAND}: "${repoRelPath}" is outside this vault.`);
      return;
    }
    vaultRel = vaultRel.split(path.sep).join("/");
    const file = this.app.vault.getAbstractFileByPath(vaultRel);
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
    } else {
      new Notice(`${BRAND}: cannot open "${vaultRel}" (deleted or not a vault file).`);
    }
  }

  /** Repo-relative path of the active file, or null. */
  private activeRepoRelPath(): string | null {
    if (!this.repo.repoRoot || !this.repo.vaultPath) return null;
    const file = this.app.workspace.getActiveFile();
    if (!file) return null;
    const abs = path.join(this.repo.vaultPath, file.path);
    return toRepoRelative(this.repo.repoRoot, abs);
  }

  /** checkCallback helper: enabled only when there's an active file in the repo. */
  private withActiveRepoFile(checking: boolean, fn: (rel: string) => void): boolean {
    const rel = this.client ? this.activeRepoRelPath() : null;
    if (!rel) return false;
    if (!checking) fn(rel);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Libra Code server lifecycle
  // ---------------------------------------------------------------------------

  isCodeServerRunning(): boolean {
    return this.codeServer != null;
  }

  codeServerUrl(): string | null {
    return this.codeServer?.url ?? null;
  }

  async startCodeServer(restart: boolean): Promise<void> {
    if (!this.client || !this.repo.repoRoot) {
      new Notice(`${BRAND}: no repository for this vault.`);
      return;
    }
    if (this.codeServer) {
      if (!restart) {
        new Notice(`${BRAND}: Libra Code is already running.`);
        return;
      }
      this.stopCodeServer(true);
    }

    const host = this.settings.codeHost || "127.0.0.1";
    const port = this.settings.codePort || 3000;
    const url = `http://${host}:${port}`;

    if (!isLoopbackHost(host)) {
      new Notice(
        `${BRAND}: Libra Code will bind to ${host} — reachable from your network and unauthenticated. Use 127.0.0.1 to keep it local.`,
        10000
      );
    }

    const notice = new Notice(`${BRAND}: starting Libra Code…`, 0);
    let proc: ChildProcess;
    try {
      proc = this.client.spawnCodeWeb({
        host,
        port,
        provider: this.settings.codeProvider || undefined,
        model: this.settings.codeModel || undefined,
        envFile: this.settings.codeEnvFile || undefined,
      });
    } catch (e) {
      notice.hide();
      new Notice(`${BRAND}: failed to launch libra code — ${errMsg(e)}`, 8000);
      return;
    }

    let stderr = "";
    proc.stderr?.on("data", (d) => (stderr += d.toString()));

    // Track this attempt before any await so the exit handler attributes
    // correctly. Identity is checked via `this.codeServer === server`.
    const server: CodeServer = { proc, host, port, url, ready: false };
    this.codeServer = server;

    // A process death during startup rejects the readiness race below, so the
    // failure is reported exactly once (not also by a separate exit notice).
    const exited = new Promise<never>((_, reject) => {
      proc.once("exit", (code) => {
        const tracked = this.codeServer === server;
        const wasReady = server.ready;
        if (tracked) {
          this.codeServer = null;
          this.emitCodeStatus();
        }
        // Only notify here for the "was running, then crashed" case.
        if (tracked && wasReady && code) {
          new Notice(`${BRAND}: Libra Code exited (code ${code}). ${firstLine(stderr)}`, 8000);
        }
        reject(new Error(`process exited (code ${code ?? "?"})`));
      });
    });
    // Prevent an unhandled rejection once the race below has already settled.
    exited.catch(() => {});

    proc.on("error", (e) => {
      if (this.codeServer === server) {
        this.codeServer = null;
        this.emitCodeStatus();
        new Notice(`${BRAND}: Libra Code error — ${e.message}`, 8000);
      }
    });

    try {
      await Promise.race([waitForPort(host, port, 25_000), exited]);
      notice.hide();
      if (this.codeServer === server) {
        server.ready = true;
        new Notice(`${BRAND}: Libra Code ready at ${url}`);
        this.emitCodeStatus();
      }
    } catch (e) {
      notice.hide();
      if (this.codeServer === server) {
        this.codeServer = null;
        this.emitCodeStatus();
      }
      new Notice(`${BRAND}: Libra Code failed to start — ${errMsg(e)}. ${firstLine(stderr)}`, 8000);
    }
  }

  stopCodeServer(silent: boolean): void {
    const server = this.codeServer;
    if (!server) {
      if (!silent) new Notice(`${BRAND}: Libra Code is not running.`);
      return;
    }
    this.codeServer = null;
    try {
      server.proc.kill();
      // Force-kill if it lingers.
      window.setTimeout(() => {
        if (server.proc.exitCode == null && !server.proc.killed) {
          try {
            server.proc.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }, 3000);
    } catch (e) {
      console.error("Libra: failed to stop code server", e);
    }
    if (!silent) new Notice(`${BRAND}: Libra Code stopped.`);
    this.emitCodeStatus();
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Conservative branch-name validation: no leading dash (would be read as a
 * CLI flag), no whitespace/control chars, and within Git ref-name rules
 * enough for our purposes.
 */
function isValidBranchName(name: string): boolean {
  if (!name || name.startsWith("-")) return false;
  // Disallow whitespace, control chars, and characters Git forbids in refs.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020~^:?*[\\\u007f]/.test(name)) return false;
  if (name.includes("..") || name.endsWith("/") || name.endsWith(".lock")) return false;
  return true;
}

/** True if a host string is a loopback address (safe to bind a local server). */
function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function firstLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 200) : "";
}
