import type { App } from "obsidian";
import { PluginSettingTab, Setting } from "obsidian";
import type LibraPlugin from "./main";

export interface LibraPluginSettings {
  /** Path to the `libra` binary. Empty means "resolve from PATH". */
  libraPath: string;

  /** Auto-refresh the source-control view this often (seconds, 0 = off). */
  refreshIntervalSeconds: number;

  /** Refresh status shortly after a vault file changes (debounced). */
  refreshOnFileChange: boolean;

  /** Default commit message template. {{date}} is substituted at commit time. */
  commitMessageTemplate: string;

  /** Stage every change automatically before committing from the commit box. */
  stageAllOnCommit: boolean;

  /** Run `pull` before `push` when invoking the Sync command. */
  pullBeforePush: boolean;

  /** Periodically commit the whole vault (minutes, 0 = off). */
  autoCommitIntervalMinutes: number;

  /** Show the branch / dirty-count indicator in the status bar. */
  showStatusBar: boolean;

  // ---- Libra Code (AI runtime) ----

  /** Host for the embedded `libra code --web` server. */
  codeHost: string;

  /** Port for the embedded `libra code --web` server. */
  codePort: number;

  /** AI provider passed to `libra code` (empty = Libra default). */
  codeProvider: string;

  /** AI model passed to `libra code` (empty = provider default). */
  codeModel: string;

  /** Path to a dotenv file with provider keys, passed via --env-file (optional). */
  codeEnvFile: string;
}

export const DEFAULT_SETTINGS: LibraPluginSettings = {
  libraPath: "",
  refreshIntervalSeconds: 0,
  refreshOnFileChange: true,
  commitMessageTemplate: "vault: update {{date}}",
  stageAllOnCommit: true,
  pullBeforePush: true,
  autoCommitIntervalMinutes: 0,
  showStatusBar: true,
  codeHost: "127.0.0.1",
  codePort: 3000,
  codeProvider: "",
  codeModel: "",
  codeEnvFile: "",
};

export class LibraSettingTab extends PluginSettingTab {
  plugin: LibraPlugin;

  constructor(app: App, plugin: LibraPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // --- Binary / detection ---
    new Setting(containerEl).setName("Libra binary").setHeading();

    new Setting(containerEl)
      .setName("Libra executable path")
      .setDesc(
        "Absolute path to the `libra` binary. Leave empty to resolve it from your system PATH (e.g. ~/.libra/bin/libra)."
      )
      .addText((text) =>
        text
          .setPlaceholder("libra")
          .setValue(this.plugin.settings.libraPath)
          .onChange(async (value) => {
            this.plugin.settings.libraPath = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Check installation")
      .setDesc("Verify that the configured `libra` binary runs and report its version.")
      .addButton((btn) =>
        btn.setButtonText("Run libra --version").onClick(async () => {
          await this.plugin.checkInstallation();
        })
      );

    // --- Working with changes ---
    new Setting(containerEl).setName("Working tree").setHeading();

    new Setting(containerEl)
      .setName("Commit message template")
      .setDesc("Prefilled into the commit box. Use {{date}} for the current date/time.")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.commitMessageTemplate)
          .onChange(async (value) => {
            this.plugin.settings.commitMessageTemplate = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Stage everything on commit")
      .setDesc("When committing from the commit box, stage all changes first (libra add -A).")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.stageAllOnCommit).onChange(async (v) => {
          this.plugin.settings.stageAllOnCommit = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Pull before push when syncing")
      .setDesc("The Sync command runs pull, then push. Disable to push only.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.pullBeforePush).onChange(async (v) => {
          this.plugin.settings.pullBeforePush = v;
          await this.plugin.saveSettings();
        })
      );

    // --- Refresh & automation ---
    new Setting(containerEl).setName("Refresh & automation").setHeading();

    new Setting(containerEl)
      .setName("Refresh on file change")
      .setDesc("Re-read status shortly after a note is modified, created, or deleted.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.refreshOnFileChange).onChange(async (v) => {
          this.plugin.settings.refreshOnFileChange = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Auto-refresh interval (seconds)")
      .setDesc("Periodically refresh the source-control view. 0 disables the timer.")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.refreshIntervalSeconds))
          .onChange(async (value) => {
            this.plugin.settings.refreshIntervalSeconds = clampInt(value, 0, 0, 86400);
            await this.plugin.saveSettings();
            this.plugin.restartTimers();
          })
      );

    new Setting(containerEl)
      .setName("Auto-commit interval (minutes)")
      .setDesc("Automatically stage and commit the whole vault on a timer. 0 disables it.")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.autoCommitIntervalMinutes))
          .onChange(async (value) => {
            this.plugin.settings.autoCommitIntervalMinutes = clampInt(value, 0, 0, 10080);
            await this.plugin.saveSettings();
            this.plugin.restartTimers();
          })
      );

    new Setting(containerEl)
      .setName("Show status-bar indicator")
      .setDesc("Display the current branch and dirty-file count in the status bar.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showStatusBar).onChange(async (v) => {
          this.plugin.settings.showStatusBar = v;
          await this.plugin.saveSettings();
          this.plugin.refreshStatusBar();
        })
      );

    // --- Libra Code (AI) ---
    new Setting(containerEl).setName("Libra Code (AI runtime)").setHeading();

    new Setting(containerEl)
      .setName("Web server host")
      .setDesc(
        "Host that `libra code --web` binds to for the embedded UI. Keep 127.0.0.1 — other addresses (e.g. 0.0.0.0) expose the unauthenticated AI runtime to your network."
      )
      .addText((text) =>
        text.setValue(this.plugin.settings.codeHost).onChange(async (value) => {
          this.plugin.settings.codeHost = value.trim() || "127.0.0.1";
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Web server port")
      .setDesc("Port that `libra code --web` listens on.")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.codePort))
          .onChange(async (value) => {
            this.plugin.settings.codePort = clampInt(value, 3000, 1, 65535);
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("AI provider")
      .setDesc("Passed as `--provider` (e.g. anthropic, openai, deepseek, gemini, kimi, zhipu, ollama, codex). Empty uses Libra's default.")
      .addText((text) =>
        text
          .setPlaceholder("anthropic")
          .setValue(this.plugin.settings.codeProvider)
          .onChange(async (value) => {
            this.plugin.settings.codeProvider = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("AI model")
      .setDesc("Passed as `--model`. Empty uses the provider default.")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.codeModel)
          .onChange(async (value) => {
            this.plugin.settings.codeModel = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Provider env file")
      .setDesc("Optional dotenv file with provider API keys, passed via `--env-file`.")
      .addText((text) =>
        text
          .setPlaceholder("/path/to/.env")
          .setValue(this.plugin.settings.codeEnvFile)
          .onChange(async (value) => {
            this.plugin.settings.codeEnvFile = value.trim();
            await this.plugin.saveSettings();
          })
      );
  }
}

/** Parse an integer from user input, clamping to [min, max] with a fallback. */
function clampInt(value: string, fallback: number, min: number, max: number): number {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
