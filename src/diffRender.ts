import type { LibraDiffData, LibraDiffFile } from "./types";

/**
 * Render a Libra diff payload into `container` as a compact, colour-coded
 * unified diff. Designed for both the diff modal and inline commit expansion.
 */
export function renderDiff(container: HTMLElement, diff: LibraDiffData | null | undefined): void {
  container.empty();
  container.addClass("libra-diff");

  if (!diff || !diff.files || diff.files.length === 0) {
    container.createDiv({ cls: "libra-muted", text: "No changes." });
    return;
  }

  const summary = container.createDiv({ cls: "libra-diff-summary libra-muted" });
  summary.setText(
    `${diff.files_changed} file(s) · +${diff.total_insertions} −${diff.total_deletions}`
  );

  for (const file of diff.files) {
    renderFileDiff(container, file);
  }
}

function renderFileDiff(container: HTMLElement, file: LibraDiffFile): void {
  const block = container.createDiv({ cls: "libra-diff-file" });
  const head = block.createDiv({ cls: "libra-diff-file-head" });
  head.createSpan({ cls: "libra-diff-path", text: file.path });
  head.createSpan({
    cls: "libra-muted libra-diff-stat",
    text: `+${file.insertions} −${file.deletions} (${file.status})`,
  });

  if (!file.hunks || file.hunks.length === 0) {
    block.createDiv({ cls: "libra-muted", text: "(binary or no textual diff)" });
    return;
  }

  const pre = block.createEl("pre", { cls: "libra-diff-body" });
  for (const hunk of file.hunks) {
    const hdr = pre.createDiv({ cls: "libra-diff-line libra-diff-hunk" });
    hdr.setText(
      `@@ -${hunk.old_start},${hunk.old_lines} +${hunk.new_start},${hunk.new_lines} @@`
    );
    for (const raw of hunk.lines) {
      const cls =
        raw.startsWith("+")
          ? "libra-diff-add"
          : raw.startsWith("-")
            ? "libra-diff-del"
            : "libra-diff-ctx";
      const line = pre.createDiv({ cls: `libra-diff-line ${cls}` });
      line.setText(raw.length ? raw : " ");
    }
  }
}
