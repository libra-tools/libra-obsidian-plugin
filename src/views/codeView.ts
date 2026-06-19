import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";

import { BRAND, ICON_CODE, VIEW_TYPE_CODE } from "../constants";
import type LibraPlugin from "../main";
import type { LibraAutomationRule, LibraUsageRow } from "../types";

type Tab = "code" | "usage" | "automation";

export class CodeView extends ItemView {
  private plugin: LibraPlugin;
  private tab: Tab = "code";
  private unsubscribe: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: LibraPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_CODE;
  }

  getDisplayText(): string {
    return `${BRAND} Code (AI)`;
  }

  getIcon(): string {
    return ICON_CODE;
  }

  async onOpen(): Promise<void> {
    this.unsubscribe = this.plugin.onCodeStatus(() => this.render());
    this.render();
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("libra-view");

    if (!this.plugin.repo.isRepo || !this.plugin.client) {
      root.createDiv({ cls: "libra-muted libra-empty", text: "No Libra repository for this vault." });
      return;
    }

    const tabs = root.createDiv({ cls: "libra-tabs" });
    const mkTab = (id: Tab, label: string) => {
      const b = tabs.createEl("button", { text: label, cls: "libra-tab" + (this.tab === id ? " is-active" : "") });
      b.onclick = () => {
        this.tab = id;
        this.render();
      };
    };
    mkTab("code", "AI Code");
    mkTab("usage", "Usage");
    mkTab("automation", "Automation");

    const body = root.createDiv({ cls: "libra-tabbody" });
    if (this.tab === "code") this.renderCodeTab(body);
    else if (this.tab === "usage") void this.renderUsageTab(body);
    else void this.renderAutomationTab(body);
  }

  // ---- AI Code (embedded web UI) -----------------------------------------

  private renderCodeTab(body: HTMLElement): void {
    const bar = body.createDiv({ cls: "libra-toolbar" });
    const running = this.plugin.isCodeServerRunning();

    const startBtn = bar.createEl("button", {
      text: running ? "Restart server" : "Start Libra Code",
      cls: "mod-cta",
    });
    startBtn.onclick = () => void this.plugin.startCodeServer(true);

    if (running) {
      const stopBtn = bar.createEl("button", { text: "Stop" });
      stopBtn.onclick = () => this.plugin.stopCodeServer(false);

      const openBtn = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Open in browser" } });
      setIcon(openBtn, "external-link");
      openBtn.onclick = () => {
        const url = this.plugin.codeServerUrl();
        if (url) window.open(url, "_blank");
      };
    }

    const provider = this.plugin.settings.codeProvider || "default provider";
    bar.createSpan({ cls: "libra-muted", text: `· ${provider}` });

    if (!running) {
      const hint = body.createDiv({ cls: "libra-empty" });
      hint.createEl("p", {
        cls: "libra-muted",
        text: "Start the Libra Code runtime to drive AI-assisted version control inside Obsidian. Configure provider/model and API keys in plugin settings.",
      });
      return;
    }

    const url = this.plugin.codeServerUrl();
    if (!url) return;

    const frameWrap = body.createDiv({ cls: "libra-frame-wrap" });
    const frame = frameWrap.createEl("iframe", { cls: "libra-frame" });
    frame.setAttribute("src", url);
    // The embedded UI is the locally-spawned, user-launched `libra code` server,
    // so it is trusted. allow-same-origin is required for it to call its own
    // backend; the sandbox is a hardening layer, not a trust boundary here.
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-popups");
  }

  // ---- Usage --------------------------------------------------------------

  private async renderUsageTab(body: HTMLElement): Promise<void> {
    const bar = body.createDiv({ cls: "libra-toolbar" });
    bar.createSpan({ cls: "libra-section-title", text: "Token & cost usage" });
    const refresh = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    refresh.onclick = () => void this.renderUsageTab(body);

    const list = body.createDiv();
    // remove any previous content below the toolbar
    while (bar.nextSibling) bar.nextSibling.remove();
    body.appendChild(list);

    list.createDiv({ cls: "libra-muted", text: "Loading usage…" });
    try {
      const report = await this.plugin.client!.usageReport({ by: "model" });
      list.empty();
      const rows = extractRows(report);
      if (rows.length === 0) {
        list.createDiv({ cls: "libra-muted", text: "No usage recorded yet. Run Libra Code to generate AI activity." });
        return;
      }
      const table = list.createEl("table", { cls: "libra-table" });
      const head = table.createEl("tr");
      ["Model", "Requests", "Input", "Output", "Cost (USD)"].forEach((h) => head.createEl("th", { text: h }));
      for (const r of rows) {
        const tr = table.createEl("tr");
        tr.createEl("td", { text: pick(r, ["model", "name", "provider", "agent"]) });
        tr.createEl("td", { text: num(r.requests) });
        tr.createEl("td", { text: num(r.input_tokens) });
        tr.createEl("td", { text: num(r.output_tokens) });
        tr.createEl("td", { text: r.cost_usd != null ? Number(r.cost_usd).toFixed(4) : "—" });
      }
    } catch (e) {
      list.empty();
      list.createDiv({ cls: "libra-error", text: e instanceof Error ? e.message : String(e) });
    }
  }

  // ---- Automation ---------------------------------------------------------

  private async renderAutomationTab(body: HTMLElement): Promise<void> {
    const bar = body.createDiv({ cls: "libra-toolbar" });
    bar.createSpan({ cls: "libra-section-title", text: "Automation rules" });
    const refresh = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    refresh.onclick = () => void this.renderAutomationTab(body);

    const list = body.createDiv();
    while (bar.nextSibling) bar.nextSibling.remove();
    body.appendChild(list);

    list.createDiv({ cls: "libra-muted", text: "Loading automation rules…" });
    try {
      const data = await this.plugin.client!.automationList();
      list.empty();
      const rules = (data.rules ?? extractRows(data)) as LibraAutomationRule[];
      if (!rules || rules.length === 0) {
        list.createDiv({ cls: "libra-muted", text: "No automation rules configured." });
        return;
      }
      for (const rule of rules) {
        const row = list.createDiv({ cls: "libra-filerow" });
        row.createSpan({ cls: "libra-filename", text: String(rule.name ?? "(unnamed)") });
        const sched = (rule as Record<string, unknown>).schedule ?? (rule as Record<string, unknown>).cron;
        if (sched) row.createSpan({ cls: "libra-filedir", text: String(sched) });
        const actions = row.createDiv({ cls: "libra-filerow-actions" });

        const dry = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Run (dry-run)" } });
        setIcon(dry, "play");
        dry.onclick = () =>
          void this.plugin.runAction(`Dry-run ${rule.name}`, (c) => c.automationRun({ rule: String(rule.name) }), {
            silentRefresh: true,
            done: () => new Notice(`Dry-run complete: ${rule.name}`),
          });

        const live = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Run (live)" } });
        setIcon(live, "zap");
        live.onclick = () =>
          void this.plugin.runAction(`Run ${rule.name}`, (c) => c.automationRun({ rule: String(rule.name), live: true }), {
            done: () => new Notice(`Ran ${rule.name}`),
          });
      }
    } catch (e) {
      list.empty();
      list.createDiv({ cls: "libra-error", text: e instanceof Error ? e.message : String(e) });
    }
  }
}

// --- helpers ---------------------------------------------------------------

function extractRows(obj: Record<string, unknown>): LibraUsageRow[] {
  if (!obj) return [];
  for (const key of ["rows", "report", "items", "models", "usage", "results"]) {
    const v = obj[key];
    if (Array.isArray(v)) return v as LibraUsageRow[];
  }
  return [];
}

function pick(r: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    if (r[k] != null) return String(r[k]);
  }
  return "—";
}

function num(v: unknown): string {
  if (v == null) return "—";
  const n = Number(v);
  return Number.isNaN(n) ? String(v) : n.toLocaleString();
}
