import { App, Modal } from "obsidian";
import { renderDiff } from "./diffRender";
import type { LibraDiffData } from "./types";

/** Modal that shows a unified diff for a file or commit. */
export class DiffModal extends Modal {
  private title: string;
  private loader: () => Promise<LibraDiffData>;

  constructor(app: App, title: string, loader: () => Promise<LibraDiffData>) {
    super(app);
    this.title = title;
    this.loader = loader;
  }

  async onOpen(): Promise<void> {
    const { contentEl, modalEl } = this;
    modalEl.addClass("libra-diff-modal");
    contentEl.createEl("h3", { text: this.title });
    const host = contentEl.createDiv();
    host.createDiv({ cls: "libra-muted", text: "Loading diff…" });
    try {
      const diff = await this.loader();
      renderDiff(host, diff);
    } catch (e) {
      host.empty();
      host.createDiv({
        cls: "libra-error",
        text: `Failed to load diff: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
