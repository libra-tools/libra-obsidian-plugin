import { ItemView, WorkspaceLeaf, setIcon } from "obsidian";

import { BRAND, ICON_HISTORY, VIEW_TYPE_HISTORY } from "../constants";
import { renderDiff } from "../diffRender";
import type LibraPlugin from "../main";
import type { LibraCommit } from "../types";

const PAGE_SIZE = 50;

export class HistoryView extends ItemView {
  private plugin: LibraPlugin;
  private unsubscribe: (() => void) | null = null;
  private limit = PAGE_SIZE;
  /** When set, history is scoped to this repo-relative file. */
  filterFile: string | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: LibraPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_HISTORY;
  }

  getDisplayText(): string {
    return `${BRAND} History`;
  }

  getIcon(): string {
    return ICON_HISTORY;
  }

  async onOpen(): Promise<void> {
    this.unsubscribe = this.plugin.onRefresh(() => void this.render());
    await this.render();
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Scope the log to a single file (or clear with null) and re-render. */
  async showForFile(file: string | null): Promise<void> {
    this.filterFile = file;
    this.limit = PAGE_SIZE;
    await this.render();
  }

  async render(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("libra-view");

    if (!this.plugin.repo.isRepo || !this.plugin.client) {
      root.createDiv({ cls: "libra-muted libra-empty", text: "No Libra repository for this vault." });
      return;
    }

    const header = root.createDiv({ cls: "libra-header" });
    const titleRow = header.createDiv({ cls: "libra-branchline" });
    titleRow.createSpan({
      cls: "libra-section-title",
      text: this.filterFile ? `History · ${this.filterFile}` : "Commit history",
    });
    if (this.filterFile) {
      const clear = titleRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Show all history" } });
      setIcon(clear, "x");
      clear.onclick = () => void this.showForFile(null);
    }

    const body = root.createDiv({ cls: "libra-scroll" });
    const loading = body.createDiv({ cls: "libra-muted", text: "Loading history…" });

    let commits: LibraCommit[];
    try {
      const data = await this.plugin.client.log({
        limit: this.limit,
        file: this.filterFile ?? undefined,
      });
      commits = data.commits ?? [];
    } catch (e) {
      loading.remove();
      body.createDiv({ cls: "libra-error", text: `Failed to load history: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    loading.remove();

    if (commits.length === 0) {
      body.createDiv({ cls: "libra-muted", text: "No commits yet." });
      return;
    }

    for (const commit of commits) {
      this.renderCommit(body, commit);
    }

    if (commits.length >= this.limit) {
      const more = body.createEl("button", { text: "Load more", cls: "libra-loadmore" });
      more.onclick = () => {
        this.limit += PAGE_SIZE;
        void this.render();
      };
    }
  }

  private renderCommit(body: HTMLElement, commit: LibraCommit): void {
    const card = body.createDiv({ cls: "libra-commit" });

    const top = card.createDiv({ cls: "libra-commit-top" });
    const subject = top.createSpan({ cls: "libra-commit-subject", text: commit.subject || "(no message)" });
    subject.setAttribute("aria-label", commit.hash);

    for (const ref of commit.refs ?? []) {
      top.createSpan({ cls: "libra-ref-chip", text: ref });
    }

    const meta = card.createDiv({ cls: "libra-commit-meta libra-muted" });
    meta.createSpan({ text: commit.short_hash });
    meta.createSpan({ text: commit.author_name });
    meta.createSpan({ text: formatDate(commit.author_date) });

    let expanded: HTMLElement | null = null;
    card.onclick = async () => {
      if (expanded) {
        expanded.remove();
        expanded = null;
        return;
      }
      expanded = card.createDiv({ cls: "libra-commit-diff" });
      expanded.createDiv({ cls: "libra-muted", text: "Loading diff…" });
      const parent = commit.parents && commit.parents.length > 0 ? commit.parents[0] : null;
      try {
        if (parent) {
          const diff = await this.plugin.client!.diffRevs(parent, commit.hash);
          if (expanded) renderDiff(expanded, diff);
        } else {
          // Root commit has no parent to diff against — list its files as added.
          if (expanded) this.renderRootCommitFiles(expanded, commit);
        }
      } catch (e) {
        if (expanded) {
          expanded.empty();
          expanded.createDiv({ cls: "libra-error", text: e instanceof Error ? e.message : String(e) });
        }
      }
    };
  }

  /** Render the file list of a parentless (root) commit, which has no diff base. */
  private renderRootCommitFiles(container: HTMLElement, commit: LibraCommit): void {
    container.empty();
    const files = commit.files ?? [];
    if (files.length === 0) {
      container.createDiv({ cls: "libra-muted", text: "Initial commit (no file list available)." });
      return;
    }
    container.createDiv({ cls: "libra-muted libra-diff-summary", text: `Initial commit · ${files.length} file(s)` });
    for (const f of files) {
      const row = container.createDiv({ cls: "libra-diff-file-head" });
      row.createSpan({ cls: "libra-diff-path", text: f.path });
      row.createSpan({ cls: "libra-muted libra-diff-stat", text: f.status });
    }
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}
