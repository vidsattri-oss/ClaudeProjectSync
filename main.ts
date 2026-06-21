import {
  App,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  normalizePath,
  requestUrl,
} from "obsidian";

// ── Types ─────────────────────────────────────────────────────────────────────

interface ClaudeProject {
  uuid: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface ClaudeConversation {
  uuid: string;
  name: string | null;
  created_at: string;
  updated_at: string;
  project_uuid?: string;
}

interface ClaudeMessage {
  uuid: string;
  role: "human" | "assistant";
  content: ClaudeContent[] | string;
  created_at: string;
}

type ClaudeContent =
  | { type: "text"; text: string }
  | { type: "tool_use"; name: string; input: unknown }
  | { type: "tool_result"; content: ClaudeContent[] | string };

interface PluginSettings {
  sessionKey: string;
  syncFolder: string;
  syncOnStartup: boolean;
  includeProjectlessChats: boolean;
  lastSyncedAt: string;
}

const DEFAULT_SETTINGS: PluginSettings = {
  sessionKey: "",
  syncFolder: "Claude Projects",
  syncOnStartup: true,
  includeProjectlessChats: false,
  lastSyncedAt: "",
};

// ── API Client ────────────────────────────────────────────────────────────────

class ClaudeApiClient {
  private orgId: string | null = null;

  constructor(private sessionKey: string) {}

  private headers() {
    return {
      "Cookie": `sessionKey=${this.sessionKey}`,
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://claude.ai/",
      "Origin": "https://claude.ai",
    };
  }

  private async get<T>(path: string): Promise<T> {
    const response = await requestUrl({
      url: `https://claude.ai${path}`,
      method: "GET",
      headers: this.headers(),
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error("Session expired — paste a fresh session key in settings.");
    }
    if (response.status !== 200) {
      throw new Error(`API error ${response.status} on ${path}`);
    }
    return response.json as T;
  }

  async getOrgId(): Promise<string> {
    if (this.orgId) return this.orgId;
    const orgs = await this.get<{ uuid: string }[]>("/api/organizations");
    if (!orgs || orgs.length === 0) throw new Error("No organisations found.");
    this.orgId = orgs[0].uuid;
    return this.orgId;
  }

  async getProjects(): Promise<ClaudeProject[]> {
    const org = await this.getOrgId();
    return this.get<ClaudeProject[]>(`/api/organizations/${org}/projects`);
  }

  async getProjectConversations(projectId: string): Promise<ClaudeConversation[]> {
    const org = await this.getOrgId();
    return this.get<ClaudeConversation[]>(
      `/api/organizations/${org}/projects/${projectId}/conversations`
    );
  }

  async getAllConversations(): Promise<ClaudeConversation[]> {
    const org = await this.getOrgId();
    return this.get<ClaudeConversation[]>(
      `/api/organizations/${org}/chat_conversations?limit=100`
    );
  }

  async getConversationMessages(conversationId: string): Promise<ClaudeMessage[]> {
    const org = await this.getOrgId();
    const data = await this.get<{ chat_messages: ClaudeMessage[] }>(
      `/api/organizations/${org}/chat_conversations/${conversationId}?tree=True&rendering_mode=raw`
    );
    return data.chat_messages ?? [];
  }
}

// ── Markdown Builder ──────────────────────────────────────────────────────────

function extractText(content: ClaudeContent[] | string): string {
  if (typeof content === "string") return content;
  return content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "tool_use") return `> *[Tool call: \`${block.name}\`]*`;
      if (block.type === "tool_result") {
        const inner = typeof block.content === "string"
          ? block.content
          : extractText(block.content);
        return `> *[Tool result: ${inner.slice(0, 300)}]*`;
      }
      return "";
    })
    .join("\n")
    .trim();
}

function buildMarkdown(conv: ClaudeConversation, messages: ClaudeMessage[]): string {
  const title = conv.name?.trim() || "Untitled conversation";
  const created = conv.created_at.slice(0, 10);
  const updated = conv.updated_at.slice(0, 10);

  const header = [
    `# ${title}`,
    "",
    `> **Created:** ${created}  `,
    `> **Updated:** ${updated}  `,
    `> **ID:** \`${conv.uuid}\``,
    "",
    "---",
    "",
  ].join("\n");

  const body = messages
    .map((msg) => {
      const speaker = msg.role === "human" ? "### You" : "### Claude";
      const text = extractText(msg.content);
      return `${speaker}\n\n${text}`;
    })
    .join("\n\n---\n\n");

  return header + body + "\n";
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function safeFilename(name: string): string {
  return name.replace(/[\\/*?:"<>|#^[\]]/g, "-").trim().slice(0, 200);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Main Plugin ───────────────────────────────────────────────────────────────

export default class ClaudeSyncPlugin extends Plugin {
  settings!: PluginSettings;
  private isSyncing = false;

  async onload() {
    await this.loadSettings();

    // Ribbon icon
    this.addRibbonIcon("refresh-cw", "Sync Claude Projects", () => this.runSync());

    // Command palette
    this.addCommand({
      id: "sync-claude-projects",
      name: "Sync Claude projects now",
      callback: () => this.runSync(),
    });

    this.addCommand({
      id: "sync-claude-full",
      name: "Full re-sync (overwrite existing notes)",
      callback: () => this.runSync(true),
    });

    // Settings tab
    this.addSettingTab(new ClaudeSyncSettingTab(this.app, this));

    // Auto-sync on startup
    if (this.settings.syncOnStartup && this.settings.sessionKey) {
      // Delay so vault is fully loaded
      setTimeout(() => this.runSync(), 3000);
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async runSync(forceOverwrite = false) {
    if (this.isSyncing) {
      new Notice("Sync already in progress…");
      return;
    }
    if (!this.settings.sessionKey) {
      new Notice("Claude Sync: paste your session key in Settings first.");
      return;
    }

    this.isSyncing = true;
    const notice = new Notice("Claude Sync: starting…", 0);

    try {
      const client = new ClaudeApiClient(this.settings.sessionKey);
      const rootFolder = normalizePath(this.settings.syncFolder);

      await this.ensureFolder(rootFolder);

      // ── Projects ──────────────────────────────────────────────────────────
      notice.setMessage("Claude Sync: fetching projects…");
      const projects = await client.getProjects();
      let saved = 0;
      let skipped = 0;

      for (const proj of projects) {
        const projFolder = normalizePath(`${rootFolder}/${safeFilename(proj.name || "Unnamed")}`);
        await this.ensureFolder(projFolder);

        // Project index note
        const indexPath = normalizePath(`${projFolder}/_index.md`);
        if (!this.app.vault.getAbstractFileByPath(indexPath)) {
          await this.app.vault.create(
            indexPath,
            `# ${proj.name}\n\n- **ID:** \`${proj.uuid}\`\n- **Created:** ${proj.created_at.slice(0, 10)}\n`
          );
        }

        notice.setMessage(`Claude Sync: syncing "${proj.name}"…`);
        const conversations = await client.getProjectConversations(proj.uuid);

        for (const conv of conversations) {
          const result = await this.syncConversation(
            client, conv, projFolder, forceOverwrite
          );
          result === "saved" ? saved++ : skipped++;
          await sleep(250); // polite rate-limit
        }
      }

      // ── Projectless chats (optional) ──────────────────────────────────────
      if (this.settings.includeProjectlessChats) {
        notice.setMessage("Claude Sync: syncing non-project chats…");
        const allConvs = await client.getAllConversations();
        const projectless = allConvs.filter((c) => !c.project_uuid);
        const miscFolder = normalizePath(`${rootFolder}/_Unsorted`);
        await this.ensureFolder(miscFolder);

        for (const conv of projectless) {
          const result = await this.syncConversation(
            client, conv, miscFolder, forceOverwrite
          );
          result === "saved" ? saved++ : skipped++;
          await sleep(250);
        }
      }

      // Update last sync time
      this.settings.lastSyncedAt = new Date().toISOString();
      await this.saveSettings();

      notice.hide();
      new Notice(`Claude Sync complete: ${saved} new, ${skipped} skipped.`, 5000);
    } catch (err) {
      notice.hide();
      console.error("Claude Sync error:", err);
      new Notice(`Claude Sync error: ${(err as Error).message}`, 8000);
    } finally {
      this.isSyncing = false;
    }
  }

  private async syncConversation(
    client: ClaudeApiClient,
    conv: ClaudeConversation,
    folder: string,
    forceOverwrite: boolean
  ): Promise<"saved" | "skipped"> {
    const title = safeFilename(conv.name?.trim() || "Untitled");
    const date = conv.updated_at.slice(0, 10);
    const filename = normalizePath(`${folder}/${date} ${title}.md`);
    const existing = this.app.vault.getAbstractFileByPath(filename);

    if (existing && !forceOverwrite) return "skipped";

    const messages = await client.getConversationMessages(conv.uuid);
    const md = buildMarkdown(conv, messages);

    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, md);
    } else {
      await this.app.vault.create(filename, md);
    }
    return "saved";
  }

  private async ensureFolder(path: string) {
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (!existing) await this.app.vault.createFolder(path);
  }
}

// ── Settings Tab ──────────────────────────────────────────────────────────────

class ClaudeSyncSettingTab extends PluginSettingTab {
  plugin: ClaudeSyncPlugin;

  constructor(app: App, plugin: ClaudeSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Claude Projects Sync" });

    // Session key
    new Setting(containerEl)
      .setName("Session key")
      .setDesc(createFragment((frag) => {
        frag.appendText("Your claude.ai session cookie. ");
        frag.createEl("a", {
          text: "How to get it →",
          href: "https://github.com/vidsattri-oss/ClaudeProjectSync#getting-your-session-key",
        });
      }))
      .addText((text) =>
        text
          .setPlaceholder("sk-ant-sid01-…")
          .setValue(this.plugin.settings.sessionKey)
          .onChange(async (value) => {
            this.plugin.settings.sessionKey = value.trim();
            await this.plugin.saveSettings();
          })
      );

    // Sync folder
    new Setting(containerEl)
      .setName("Sync folder")
      .setDesc("Vault folder where Claude notes will be saved.")
      .addText((text) =>
        text
          .setPlaceholder("Claude Projects")
          .setValue(this.plugin.settings.syncFolder)
          .onChange(async (value) => {
            this.plugin.settings.syncFolder = value || "Claude Projects";
            await this.plugin.saveSettings();
          })
      );

    // Sync on startup
    new Setting(containerEl)
      .setName("Sync on startup")
      .setDesc("Automatically sync every time Obsidian launches.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncOnStartup)
          .onChange(async (value) => {
            this.plugin.settings.syncOnStartup = value;
            await this.plugin.saveSettings();
          })
      );

    // Include unsorted chats
    new Setting(containerEl)
      .setName("Include non-project chats")
      .setDesc("Also sync conversations not assigned to any project (saved in _Unsorted).")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeProjectlessChats)
          .onChange(async (value) => {
            this.plugin.settings.includeProjectlessChats = value;
            await this.plugin.saveSettings();
          })
      );

    // Sync now button
    new Setting(containerEl)
      .setName("Sync now")
      .setDesc("Fetch all new conversations immediately.")
      .addButton((btn) =>
        btn
          .setButtonText("Sync")
          .setCta()
          .onClick(() => this.plugin.runSync())
      );

    // Full re-sync button
    new Setting(containerEl)
      .setName("Full re-sync")
      .setDesc("Re-download and overwrite all notes (useful after a schema change).")
      .addButton((btn) =>
        btn
          .setButtonText("Re-sync everything")
          .setWarning()
          .onClick(() => this.plugin.runSync(true))
      );

    // Last sync
    if (this.plugin.settings.lastSyncedAt) {
      containerEl.createEl("p", {
        text: `Last synced: ${new Date(this.plugin.settings.lastSyncedAt).toLocaleString()}`,
        cls: "setting-item-description",
      });
    }
  }
}
