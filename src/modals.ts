import { App, FuzzySuggestModal, Modal, Setting } from "obsidian";
import type { LibraBranch } from "./types";

/** Pick a branch (and optionally create a new one) from a fuzzy list. */
export class BranchSuggestModal extends FuzzySuggestModal<LibraBranch> {
  private branches: LibraBranch[];
  private onChoose: (branch: LibraBranch) => void;

  constructor(app: App, branches: LibraBranch[], onChoose: (branch: LibraBranch) => void) {
    super(app);
    this.branches = branches;
    this.onChoose = onChoose;
    this.setPlaceholder("Switch to branch…");
  }

  getItems(): LibraBranch[] {
    return this.branches;
  }

  getItemText(item: LibraBranch): string {
    return (item.current ? "● " : "  ") + item.name;
  }

  onChooseItem(item: LibraBranch): void {
    this.onChoose(item);
  }
}

/** A single-line text prompt (e.g. new branch name). */
export class TextInputModal extends Modal {
  private title: string;
  private placeholder: string;
  private initial: string;
  private cta: string;
  private onSubmit: (value: string) => void;

  constructor(
    app: App,
    opts: { title: string; placeholder?: string; initial?: string; cta?: string },
    onSubmit: (value: string) => void
  ) {
    super(app);
    this.title = opts.title;
    this.placeholder = opts.placeholder ?? "";
    this.initial = opts.initial ?? "";
    this.cta = opts.cta ?? "OK";
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: this.title });

    let value = this.initial;
    const input = new Setting(contentEl).addText((text) => {
      text.setPlaceholder(this.placeholder).setValue(this.initial);
      text.inputEl.style.width = "100%";
      text.onChange((v) => (value = v));
      text.inputEl.addEventListener("keydown", (evt) => {
        if (evt.key === "Enter") {
          evt.preventDefault();
          submit();
        }
      });
      // Focus once the modal is in the DOM.
      window.setTimeout(() => text.inputEl.focus(), 0);
    });
    input.settingEl.style.border = "none";
    input.settingEl.style.padding = "0";

    const submit = () => {
      const trimmed = value.trim();
      if (!trimmed) return;
      this.close();
      this.onSubmit(trimmed);
    };

    new Setting(contentEl)
      .addButton((b) => b.setButtonText(this.cta).setCta().onClick(submit))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Read-only modal that shows preformatted text (blame, publish status, …). */
export class TextModal extends Modal {
  private title: string;
  private body: string;

  constructor(app: App, title: string, body: string) {
    super(app);
    this.title = title;
    this.body = body;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: this.title });
    const pre = contentEl.createEl("pre", { cls: "libra-textmodal" });
    pre.setText(this.body);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Yes/No confirmation for destructive actions (e.g. discard changes). */
export class ConfirmModal extends Modal {
  private title: string;
  private body: string;
  private cta: string;
  private onConfirm: () => void;

  constructor(
    app: App,
    opts: { title: string; body: string; cta?: string },
    onConfirm: () => void
  ) {
    super(app);
    this.title = opts.title;
    this.body = opts.body;
    this.cta = opts.cta ?? "Confirm";
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: this.title });
    contentEl.createEl("p", { text: this.body });
    new Setting(contentEl)
      .addButton((b) =>
        b
          .setButtonText(this.cta)
          .setWarning()
          .onClick(() => {
            this.close();
            this.onConfirm();
          })
      )
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
