import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";

import { BRAND, ICON_PLUGIN, VIEW_TYPE_SOURCE_CONTROL } from "../constants";
import type LibraPlugin from "../main";
import { normalizeStatus } from "../status";
import type { FileChange, LibraStatusData } from "../types";

export class SourceControlView extends ItemView {
  private plugin: LibraPlugin;
  private unsubscribe: (() => void) | null = null;
  /** Bumps on every render so stale async renders can bail out. */
  private renderToken = 0;
  private commitMessage = "";

  constructor(leaf: WorkspaceLeaf, plugin: LibraPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_SOURCE_CONTROL;
  }

  getDisplayText(): string {
    return `${BRAND} Source Control`;
  }

  getIcon(): string {
    return ICON_PLUGIN;
  }

  async onOpen(): Promise<void> {
    this.unsubscribe = this.plugin.onRefresh(() => void this.render());
    await this.render();
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  async render(): Promise<void> {
    const token = ++this.renderToken;
    const root = this.contentEl;
    root.empty();
    root.addClass("libra-view");

    if (!this.plugin.repo.isRepo || !this.plugin.client) {
      this.renderNoRepo(root);
      return;
    }

    const header = root.createDiv({ cls: "libra-header" });
    this.renderToolbar(header);

    const body = root.createDiv({ cls: "libra-scroll" });
    const loading = body.createDiv({ cls: "libra-muted", text: "Loading status…" });

    let status: LibraStatusData;
    try {
      status = await this.plugin.client.status();
    } catch (e) {
      if (token !== this.renderToken) return;
      loading.remove();
      body.createDiv({ cls: "libra-error", text: `Failed to read status: ${errText(e)}` });
      return;
    }
    if (token !== this.renderToken) return;
    loading.remove();

    this.renderBranchLine(header, status);

    const { staged, unstaged } = normalizeStatus(status);

    this.renderCommitBox(body, staged);

    this.renderSection(body, "Staged changes", staged, true);
    this.renderSection(body, "Changes", unstaged, false);

    if (staged.length === 0 && unstaged.length === 0) {
      body.createDiv({ cls: "libra-muted libra-clean", text: "✓ Working tree clean" });
    }
  }

  // ---- pieces -------------------------------------------------------------

  private renderNoRepo(root: HTMLElement): void {
    const empty = root.createDiv({ cls: "libra-empty" });
    empty.createEl("h3", { text: `${BRAND} VCS` });
    if (!this.plugin.repo.vaultPath) {
      empty.createEl("p", {
        text: "This plugin is desktop-only and needs filesystem access.",
        cls: "libra-muted",
      });
      return;
    }
    empty.createEl("p", {
      text: "This vault is not inside a Libra repository yet.",
      cls: "libra-muted",
    });
    const btn = empty.createEl("button", { text: "Initialize Libra repository here", cls: "mod-cta" });
    btn.onclick = () => void this.plugin.initRepo();

    const docs = empty.createEl("p", { cls: "libra-muted" });
    docs.appendText("Or run ");
    docs.createEl("code", { text: "libra init" });
    docs.appendText(" in your vault folder from a terminal.");
  }

  private renderToolbar(header: HTMLElement): void {
    const bar = header.createDiv({ cls: "libra-toolbar" });
    const tool = (icon: string, label: string, fn: () => void) => {
      const b = bar.createEl("button", { cls: "clickable-icon libra-tool", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.onclick = fn;
      return b;
    };
    tool("refresh-cw", "Refresh", () => void this.plugin.refresh());
    tool("git-commit-horizontal", "Commit…", () => this.plugin.commandCommit());
    tool("arrow-down-up", "Sync (pull + push)", () => void this.plugin.sync());
    tool("download", "Pull", () => void this.plugin.pull());
    tool("upload", "Push", () => void this.plugin.push());
    tool("git-branch-plus", "Switch / create branch", () => void this.plugin.switchBranchInteractive());
    tool("history", "History", () => void this.plugin.activateView("history"));
    tool("bot", "Libra Code (AI)", () => void this.plugin.activateView("code"));
  }

  private renderBranchLine(header: HTMLElement, status: LibraStatusData): void {
    const line = header.createDiv({ cls: "libra-branchline" });
    const branchBtn = line.createEl("button", { cls: "libra-branch-chip", attr: { "aria-label": "Switch branch" } });
    setIcon(branchBtn.createSpan(), "git-branch");
    branchBtn.createSpan({ text: status.head?.name ?? "(detached)" });
    branchBtn.onclick = () => void this.plugin.switchBranchInteractive();

    const up = status.upstream;
    if (up) {
      if (up.gone || !up.remote_ref) {
        line.createSpan({ cls: "libra-muted libra-track", text: "no upstream" });
      } else {
        const ahead = up.ahead ?? 0;
        const behind = up.behind ?? 0;
        const txt = ahead === 0 && behind === 0 ? "up to date" : `↑${ahead} ↓${behind}`;
        line.createSpan({ cls: "libra-track", text: txt });
      }
    }
  }

  private renderCommitBox(body: HTMLElement, staged: FileChange[]): void {
    const box = body.createDiv({ cls: "libra-commitbox" });
    const ta = box.createEl("textarea", {
      cls: "libra-commit-input",
      attr: { rows: "2", placeholder: "Commit message (Ctrl/Cmd+Enter to commit)" },
    });
    ta.value = this.commitMessage || this.plugin.defaultCommitMessage();
    ta.addEventListener("input", () => (this.commitMessage = ta.value));
    ta.addEventListener("keydown", (evt) => {
      if ((evt.ctrlKey || evt.metaKey) && evt.key === "Enter") {
        evt.preventDefault();
        doCommit();
      }
    });

    const doCommit = () => {
      const msg = ta.value.trim();
      if (!msg) {
        new Notice("Enter a commit message first.");
        return;
      }
      this.commitMessage = "";
      void this.plugin.commitWithMessage(msg);
    };

    const row = box.createDiv({ cls: "libra-commit-actions" });
    const stagedNote = this.plugin.settings.stageAllOnCommit
      ? "all changes will be staged"
      : `${staged.length} staged`;
    row.createSpan({ cls: "libra-muted", text: stagedNote });
    const commitBtn = row.createEl("button", { text: "Commit", cls: "mod-cta" });
    commitBtn.onclick = doCommit;
  }

  private renderSection(body: HTMLElement, title: string, items: FileChange[], staged: boolean): void {
    if (items.length === 0) return;
    const section = body.createDiv({ cls: "libra-section" });
    const head = section.createDiv({ cls: "libra-section-head" });
    head.createSpan({ cls: "libra-section-title", text: `${title} (${items.length})` });

    const bulk = head.createDiv({ cls: "libra-section-actions" });
    if (staged) {
      this.iconBtn(bulk, "minus", "Unstage all", () =>
        void this.plugin.runAction("Unstage all", (c) => c.unstage(items.map((i) => i.path)))
      );
    } else {
      this.iconBtn(bulk, "plus", "Stage all", () =>
        void this.plugin.runAction("Stage all", (c) => c.addAll())
      );
    }

    const list = section.createDiv({ cls: "libra-filelist" });
    for (const item of items) {
      this.renderFileRow(list, item, staged);
    }
  }

  private renderFileRow(list: HTMLElement, item: FileChange, staged: boolean): void {
    const row = list.createDiv({ cls: "libra-filerow" });

    const badge = row.createSpan({ cls: `libra-badge libra-badge-${item.kind}` });
    badge.setText(kindLetter(item.kind));
    badge.setAttribute("aria-label", item.kind);

    const name = row.createSpan({ cls: "libra-filename", text: basename(item.path) });
    name.setAttribute("aria-label", item.path);
    name.onclick = () => void this.plugin.openRepoFile(item.path);

    const dir = dirname(item.path);
    if (dir) row.createSpan({ cls: "libra-filedir", text: dir });

    const actions = row.createDiv({ cls: "libra-filerow-actions" });
    this.iconBtn(actions, "diff", "View diff", () => void this.plugin.showFileDiff(item.path, staged));
    if (staged) {
      this.iconBtn(actions, "minus", "Unstage", () =>
        void this.plugin.runAction(`Unstage ${basename(item.path)}`, (c) => c.unstage([item.path]))
      );
    } else {
      this.iconBtn(actions, "plus", "Stage", () =>
        void this.plugin.runAction(`Stage ${basename(item.path)}`, (c) => c.add([item.path]))
      );
      if (item.kind !== "untracked") {
        this.iconBtn(actions, "undo-2", "Discard changes", () => this.plugin.discardFile(item.path));
      }
    }
  }

  private iconBtn(parent: HTMLElement, icon: string, label: string, fn: () => void): void {
    const b = parent.createEl("button", { cls: "clickable-icon libra-rowbtn", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.onclick = (evt) => {
      evt.stopPropagation();
      fn();
    };
  }
}

// --- small helpers (local, no node deps) -----------------------------------

function kindLetter(kind: FileChange["kind"]): string {
  switch (kind) {
    case "new":
      return "A";
    case "modified":
      return "M";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "U";
  }
}

function basename(p: string): string {
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(i + 1) : p;
}

function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(0, i) : "";
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
