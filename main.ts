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
  sender: "human" | "assistant";
  text: string | null;
  created_at: string;
  parent_message_uuid?: string;
}

interface PluginSettings {
  sessionKey: string;
  syncFolder: string;
  syncOnStartup: boolean;
  includeProjectlessChats: boolean;
  lastSyncedAt: string;
  excludeTagWords: string;
}

const DEFAULT_SETTINGS: PluginSettings = {
  sessionKey: "",
  syncFolder: "Claude Projects",
  syncOnStartup: true,
  includeProjectlessChats: false,
  lastSyncedAt: "",
  excludeTagWords: "",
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
    if (!orgs?.length) throw new Error("No organisations found.");
    this.orgId = orgs[0].uuid;
    return this.orgId;
  }

  async getProjects(): Promise<ClaudeProject[]> {
    const org = await this.getOrgId();
    const data = await this.get<any>(`/api/organizations/${org}/projects`);
    return Array.isArray(data) ? data : data?.projects ?? [];
  }

  async getProjectConversations(projectId: string): Promise<ClaudeConversation[]> {
    const org = await this.getOrgId();
    const all: ClaudeConversation[] = [];
    let offset = 0;
    while (true) {
      const data = await this.get<any>(
        `/api/organizations/${org}/projects/${projectId}/conversations?limit=100&offset=${offset}`
      );
      const page: ClaudeConversation[] = Array.isArray(data) ? data : data?.conversations ?? [];
      all.push(...page);
      if (page.length < 100) break;
      offset += 100;
    }
    return all;
  }

  async getAllConversations(): Promise<ClaudeConversation[]> {
    const org = await this.getOrgId();
    const all: ClaudeConversation[] = [];
    let offset = 0;
    while (true) {
      const data = await this.get<any>(
        `/api/organizations/${org}/chat_conversations?limit=100&offset=${offset}`
      );
      const page = Array.isArray(data) ? data : data?.conversations ?? [];
      all.push(...page);
      if (page.length < 100) break;
      offset += 100;
    }
    return all;
  }

  async getConversationMessages(conversationId: string): Promise<ClaudeMessage[]> {
    const org = await this.getOrgId();
    const data = await this.get<any>(
      `/api/organizations/${org}/chat_conversations/${conversationId}?tree=True&rendering_mode=raw`
    );
    const all: ClaudeMessage[] = data.chat_messages ?? [];
    if (!all.length) return [];

    // Follow current_leaf_message_uuid → parent_message_uuid to get only the active branch
    const byId = new Map(all.map((m: any) => [m.uuid, m]));
    const path: ClaudeMessage[] = [];
    let cur: any = byId.get(data.current_leaf_message_uuid);
    while (cur) {
      path.unshift(cur);
      cur = byId.get(cur.parent_message_uuid);
    }
    return path.length ? path : all;
  }
}

// ── Semantic Tagger (local, no API) ──────────────────────────────────────────

const STOPWORDS = new Set([
  "a","about","after","again","all","also","am","an","and","any","are","as","at",
  "back","be","because","been","being","between","both","but","by","came","can",
  "come","could","day","did","different","does","doing","done","dont","each","end",
  "even","every","example","few","first","follow","for","found","from","get","give",
  "going","good","great","had","has","have","having","he","help","her","here","him",
  "his","home","how","into","its","just","know","large","let","like","long","look",
  "make","many","may","me","mean","more","most","much","my","need","never","new",
  "next","no","not","note","now","of","often","old","on","one","only","or","other",
  "our","out","over","own","people","put","right","said","same","say","see","she",
  "should","show","small","so","some","still","such","take","tell","than","that",
  "the","their","them","then","there","these","they","thing","this","those","through",
  "time","to","too","under","up","us","use","using","very","was","way","we","well",
  "went","were","what","when","where","which","while","who","will","with","work",
  "would","year","you","your",
  // Claude conversation noise
  "claude","human","assistant","question","response","message","based","however",
  "including","provide","think","want","might","likely","often","around","really",
  "actually","something","anything","nothing","everything","already","always","never",
  "example","sure","okay","great","hello","thanks","please","yes","absolutely",
  // Plugin-injected callout text
  "artifact","artifacts","synced","requires","enterprise","note",
  // Obsidian metadata noise
  "created","updated","index","project","chat",
]);

const ARTIFACT_RE = /`{3}[\r\n]+This block is not supported on your current device yet\.[\r\n]+`{3}/g;

function tokenise(text: string): string[] {
  return text
    .replace(ARTIFACT_RE, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]*`/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/#{1,6}\s*/g, "")
    .replace(/[*_~>|[\](){}]/g, " ")
    .replace(/[^a-zA-Z\s-]/g, " ")
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(w => w.length >= 4 && !STOPWORDS.has(w));
}

function extractTags(title: string, messages: ClaudeMessage[], maxTags = 5, extraExclusions: Set<string> = new Set()): string[] {
  const titleTokens = tokenise(title);
  const bodyTokens: string[] = [];
  for (const msg of messages) {
    if (msg.text?.trim()) bodyTokens.push(...tokenise(msg.text));
  }
  // Also treat title words as body tokens (for bigram detection)
  const allTokens = [...titleTokens, ...bodyTokens];

  // Unigram frequencies (title words get 3× weight)
  const freq = new Map<string, number>();
  for (const w of titleTokens) {
    if (!extraExclusions.has(w)) freq.set(w, (freq.get(w) ?? 0) + 3);
  }
  for (const w of bodyTokens) {
    if (!extraExclusions.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  }

  // Bigrams from full token stream
  const biFreq = new Map<string, number>();
  for (let i = 0; i < allTokens.length - 1; i++) {
    const bg = `${allTokens[i]}-${allTokens[i + 1]}`;
    biFreq.set(bg, (biFreq.get(bg) ?? 0) + 1);
  }

  // Phase 1: pick the best bigrams (up to half the slots)
  // Title bigrams: no frequency threshold (they're inherently meaningful)
  // Body bigrams: need cnt >= 2
  const titleBigrams = new Set<string>();
  for (let i = 0; i < titleTokens.length - 1; i++) {
    titleBigrams.add(`${titleTokens[i]}-${titleTokens[i + 1]}`);
  }

  const topBigrams: string[] = [];
  const bigramWords = new Set<string>();
  const sortedBigrams = [...biFreq.entries()]
    .filter(([bg, cnt]) => titleBigrams.has(bg) || cnt >= 2)
    .sort((a, b) => b[1] - a[1]);
  for (const [bg] of sortedBigrams) {
    if (topBigrams.length >= Math.ceil(maxTags / 2)) break;
    const parts = bg.split("-");
    if (parts.some(p => bigramWords.has(p))) continue;
    topBigrams.push(bg);
    parts.forEach(p => bigramWords.add(p));
  }

  // Phase 2: fill remaining slots with top unigrams not already in a bigram
  const topUnigrams: string[] = [];
  const sortedUnigrams = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  for (const [w] of sortedUnigrams) {
    if (topBigrams.length + topUnigrams.length >= maxTags) break;
    if (bigramWords.has(w)) continue;
    topUnigrams.push(w);
  }

  return [...topBigrams, ...topUnigrams].map(t => `auto/${t}`);
}

// ── Markdown Builder ──────────────────────────────────────────────────────────

const RELATED_START = "<!-- claude-related-start -->";
const RELATED_END   = "<!-- claude-related-end -->";

function buildMarkdown(conv: ClaudeConversation, messages: ClaudeMessage[], projectName?: string, tags: string[] = []): string {
  const title = conv.name?.trim() || "Untitled conversation";
  const created = conv.created_at.slice(0, 10);
  const updated = conv.updated_at.slice(0, 10);

  // YAML frontmatter (Dataview-queryable, shows in Obsidian tag pane)
  const frontmatter = [
    "---",
    `created: ${created}`,
    `updated: ${updated}`,
    `id: "${conv.uuid}"`,
    projectName ? `project: "${projectName}"` : null,
    tags.length ? `tags:\n${tags.map(t => `  - ${t}`).join("\n")}` : null,
    "---",
    "",
  ].filter(l => l !== null).join("\n");

  const header = [
    `# ${title}`,
    "",
    `> **Created:** ${created}  `,
    `> **Updated:** ${updated}  `,
    `> **ID:** \`${conv.uuid}\``,
    projectName ? `> **Project:** [[_index|${projectName}]]` : null,
    "",
    "---",
    "",
  ].filter(l => l !== null).join("\n");

  const body = messages
    .filter((msg) => msg.text?.trim())
    .map((msg) => {
      const speaker = msg.sender === "human" ? "### You" : "### Claude";
      const raw = msg.text ?? "";
      const artifactCount = (raw.match(ARTIFACT_RE) ?? []).length;
      const text = raw.replace(ARTIFACT_RE, "").trim();
      const prefix = artifactCount > 0
        ? `> [!note]- ${artifactCount} artifact${artifactCount > 1 ? "s" : ""} (not synced — requires Enterprise API)\n\n`
        : "";
      return `${speaker}\n\n${prefix}${text}`;
    })
    .join("\n\n---\n\n");

  return frontmatter + header + body + "\n";
}

function injectRelatedSection(content: string, relatedLinks: string[]): string {
  // Replace existing related section or append a new one
  const section = relatedLinks.length
    ? `\n\n${RELATED_START}\n## Related\n\n${relatedLinks.join("\n")}\n${RELATED_END}`
    : "";

  const startIdx = content.indexOf(RELATED_START);
  const endIdx = content.indexOf(RELATED_END);
  if (startIdx !== -1 && endIdx !== -1) {
    return content.slice(0, startIdx).trimEnd() + section;
  }
  return content.trimEnd() + section;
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

    new Notice("Claude Sync v1.2.0 loaded ✓", 3000);

    this.addRibbonIcon("refresh-cw", "Sync Claude Projects", () => this.runSync());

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

    this.addCommand({
      id: "debug-probe-artifacts",
      name: "Debug: probe artifact endpoints",
      callback: async () => {
        if (!this.settings.sessionKey) { new Notice("Add your session key first."); return; }
        const probe = async (url: string): Promise<string> => {
          try {
            const r = await requestUrl({
              url: `https://claude.ai${url}`,
              method: "GET",
              headers: {
                "Cookie": `sessionKey=${this.settings.sessionKey}`,
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Referer": "https://claude.ai/",
                "Origin": "https://claude.ai",
              },
            });
            const body = typeof r.json === "object" ? JSON.stringify(r.json, null, 2) : r.text;
            return `HTTP ${r.status}\n${body?.slice(0, 1500) ?? "(empty)"}`;
          } catch (e) {
            return `ERROR: ${(e as Error).message}`;
          }
        };

        try {
          const client = new ClaudeApiClient(this.settings.sessionKey);
          const org = await client.getOrgId();
          const projects = await client.getProjects();
          const convs = await client.getProjectConversations(projects[0].uuid);
          const conv = convs[0];
          const proj = projects[0];

          new Notice("Probing artifact endpoints… (takes ~10s)", 12000);

          // 1. Conversation with no rendering_mode — does it expose artifacts?
          const noMode = await probe(
            `/api/organizations/${org}/chat_conversations/${conv.uuid}?tree=True`
          );
          // 2. Explicit artifacts endpoint on a conversation
          const convArtifacts = await probe(
            `/api/organizations/${org}/chat_conversations/${conv.uuid}/artifacts`
          );
          // 3. Project-level artifacts
          const projArtifacts = await probe(
            `/api/organizations/${org}/projects/${proj.uuid}/artifacts`
          );
          // 4. Org-level artifacts
          const orgArtifacts = await probe(
            `/api/organizations/${org}/artifacts`
          );
          // 5. Files endpoint
          const files = await probe(
            `/api/organizations/${org}/chat_conversations/${conv.uuid}/files`
          );
          // 6. Sync sources
          const syncSources = await probe(
            `/api/organizations/${org}/chat_conversations/${conv.uuid}/sync_sources`
          );
          // 7. Conversation without tree — sometimes different structure
          const noTree = await probe(
            `/api/organizations/${org}/chat_conversations/${conv.uuid}`
          );

          // Also dump full raw message JSON for first assistant message (all fields)
          const rawConv = await requestUrl({
            url: `https://claude.ai/api/organizations/${org}/chat_conversations/${conv.uuid}?tree=True&rendering_mode=raw`,
            method: "GET",
            headers: {
              "Cookie": `sessionKey=${this.settings.sessionKey}`,
              "Content-Type": "application/json",
              "Accept": "application/json",
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              "Referer": "https://claude.ai/",
              "Origin": "https://claude.ai",
            },
          });
          const rawData = rawConv.json as any;
          const firstAssistant = (rawData.chat_messages ?? []).find((m: any) => m.sender === "assistant");
          const allFields = firstAssistant ? JSON.stringify(firstAssistant, null, 2) : "none";

          const lines = [
            `conv: ${conv.name} (${conv.uuid})`,
            `proj: ${proj.name} (${proj.uuid})`,
            `org: ${org}`,
            "",
            "══ 1. Conversation (no rendering_mode) ══",
            noMode,
            "",
            "══ 2. Conversation artifacts endpoint ══",
            convArtifacts,
            "",
            "══ 3. Project artifacts ══",
            projArtifacts,
            "",
            "══ 4. Org artifacts ══",
            orgArtifacts,
            "",
            "══ 5. Files endpoint ══",
            files,
            "",
            "══ 6. Sync sources ══",
            syncSources,
            "",
            "══ 7. Conversation (no tree) ══",
            noTree.slice(0, 1000),
            "",
            "══ 8. First assistant message — ALL fields ══",
            allFields,
          ];

          const content = lines.join("\n");
          const path = normalizePath("claude-artifact-probe.txt");
          const ex = this.app.vault.getAbstractFileByPath(path);
          if (ex instanceof TFile) await this.app.vault.modify(ex, content);
          else await this.app.vault.create(path, content);
          new Notice("Probe complete — see claude-artifact-probe.txt");
        } catch (e) {
          new Notice("Probe error: " + (e as Error).message);
          console.error(e);
        }
      },
    });

    this.addSettingTab(new ClaudeSyncSettingTab(this.app, this));

    if (this.settings.syncOnStartup && this.settings.sessionKey) {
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
    if (this.isSyncing) { new Notice("Sync already in progress…"); return; }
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

      notice.setMessage("Claude Sync: fetching projects…");
      const projects = await client.getProjects();
      let saved = 0, skipped = 0;

      for (const proj of projects) {
        const projFolder = normalizePath(`${rootFolder}/${safeFilename(proj.name || "Unnamed")}`);
        await this.ensureFolder(projFolder);

        notice.setMessage(`Claude Sync: syncing "${proj.name}"…`);
        const conversations = await client.getProjectConversations(proj.uuid);
        const convLinks: string[] = [];
        const noteIndex: { filename: string; displayName: string; tags: string[] }[] = [];

        for (const conv of conversations) {
          const result = await this.syncConversation(client, conv, projFolder, forceOverwrite, proj.name);
          const title = safeFilename(conv.name?.trim() || "Untitled");
          const date = conv.updated_at.slice(0, 10);
          convLinks.push(`- [[${date} ${title}]]`);
          noteIndex.push({
            filename: normalizePath(`${projFolder}/${date} ${title}.md`),
            displayName: conv.name?.trim() || "Untitled",
            tags: result.tags,
          });
          result.status === "saved" ? saved++ : skipped++;
          // For skipped notes, still read their existing tags for cross-linking
          if (result.status === "skipped") {
            const existingFile = this.app.vault.getAbstractFileByPath(result.filename);
            if (existingFile instanceof TFile) {
              const existingContent = await this.app.vault.read(existingFile);
              const tagMatch = existingContent.match(/^tags:\n((?:  - .+\n)*)/m);
              if (tagMatch) {
                const existingTags = [...tagMatch[1].matchAll(/  - (.+)/g)].map(m => m[1]);
                noteIndex[noteIndex.length - 1].tags = existingTags;
              }
            }
          }
          await sleep(250);
        }

        notice.setMessage(`Claude Sync: linking "${proj.name}"…`);
        await this.updateRelatedLinks(noteIndex);

        const indexPath = normalizePath(`${projFolder}/_index.md`);
        const indexContent = [
          `# ${proj.name}`, "",
          `- **ID:** \`${proj.uuid}\``,
          `- **Created:** ${proj.created_at.slice(0, 10)}`,
          `- **Chats:** ${conversations.length}`,
          "", "## Chats", "", ...convLinks,
        ].join("\n");
        const existingIndex = this.app.vault.getAbstractFileByPath(indexPath);
        if (existingIndex instanceof TFile) await this.app.vault.modify(existingIndex, indexContent);
        else await this.app.vault.create(indexPath, indexContent);
      }

      if (this.settings.includeProjectlessChats) {
        notice.setMessage("Claude Sync: syncing non-project chats…");
        const allConvs = await client.getAllConversations();
        const projectless = allConvs.filter((c) => !c.project_uuid);
        const miscFolder = normalizePath(`${rootFolder}/_Unsorted`);
        await this.ensureFolder(miscFolder);
        for (const conv of projectless) {
          const result = await this.syncConversation(client, conv, miscFolder, forceOverwrite);
          result.status === "saved" ? saved++ : skipped++;
          await sleep(250);
        }
      }

      this.settings.lastSyncedAt = new Date().toISOString();
      await this.saveSettings();
      notice.hide();
      new Notice(`Claude Sync complete: ${saved} saved, ${skipped} skipped.`, 5000);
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
    forceOverwrite: boolean,
    projectName?: string
  ): Promise<{ status: "saved" | "skipped"; filename: string; tags: string[] }> {
    const title = safeFilename(conv.name?.trim() || "Untitled");
    const date = conv.updated_at.slice(0, 10);
    const filename = normalizePath(`${folder}/${date} ${title}.md`);
    const existing = this.app.vault.getAbstractFileByPath(filename);
    if (existing && !forceOverwrite) {
      return { status: "skipped", filename, tags: [] };
    }

    const messages = await client.getConversationMessages(conv.uuid);
    const exclusions = new Set(
      this.settings.excludeTagWords.split(",").map(w => w.trim().toLowerCase()).filter(Boolean)
    );
    const tags = extractTags(conv.name?.trim() || "Untitled", messages, 5, exclusions);
    const md = buildMarkdown(conv, messages, projectName, tags);

    if (existing instanceof TFile) await this.app.vault.modify(existing, md);
    else await this.app.vault.create(filename, md);
    return { status: "saved", filename, tags };
  }

  private async updateRelatedLinks(
    noteIndex: { filename: string; displayName: string; tags: string[] }[]
  ) {
    // Only consider notes that have tags
    const tagged = noteIndex.filter(n => n.tags.length > 0);

    for (const note of tagged) {
      // Score every other note by number of shared tags
      const scored = tagged
        .filter(other => other.filename !== note.filename)
        .map(other => {
          const shared = note.tags.filter(t => other.tags.includes(t));
          return { other, shared };
        })
        .filter(({ shared }) => shared.length > 0)
        .sort((a, b) => b.shared.length - a.shared.length)
        .slice(0, 5);

      if (!scored.length) continue;

      const links = scored.map(({ other, shared }) => {
        const nameOnly = other.displayName;
        // Use just the filename (no path) as Obsidian resolves it
        const linkTarget = other.filename.split("/").pop()?.replace(/\.md$/, "") ?? nameOnly;
        const sharedStr = shared.map(t => t.replace("auto/", "")).join(", ");
        return `- [[${linkTarget}|${nameOnly}]] — *${sharedStr}*`;
      });

      const file = this.app.vault.getAbstractFileByPath(note.filename);
      if (!(file instanceof TFile)) continue;
      const content = await this.app.vault.read(file);
      const updated = injectRelatedSection(content, links);
      if (updated !== content) await this.app.vault.modify(file, updated);
    }
  }

  private async ensureFolder(path: string) {
    if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.createFolder(path);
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

    new Setting(containerEl)
      .setName("Session key")
      .setDesc(createFragment((frag) => {
        frag.appendText("Your claude.ai session cookie (F12 → Application → Cookies → sessionKey). ");
        frag.createEl("a", { text: "How to get it →", href: "https://github.com/vidsattri-oss/ClaudeProjectSync#getting-your-session-key" });
      }))
      .addText((text) =>
        text.setPlaceholder("sk-ant-sid01-…").setValue(this.plugin.settings.sessionKey)
          .onChange(async (value) => { this.plugin.settings.sessionKey = value.trim(); await this.plugin.saveSettings(); })
      );

    new Setting(containerEl)
      .setName("Sync folder")
      .setDesc("Vault folder where Claude notes will be saved.")
      .addText((text) =>
        text.setPlaceholder("Claude Projects").setValue(this.plugin.settings.syncFolder)
          .onChange(async (value) => { this.plugin.settings.syncFolder = value || "Claude Projects"; await this.plugin.saveSettings(); })
      );

    new Setting(containerEl)
      .setName("Sync on startup")
      .setDesc("Automatically sync every time Obsidian launches.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.syncOnStartup)
          .onChange(async (value) => { this.plugin.settings.syncOnStartup = value; await this.plugin.saveSettings(); })
      );

    new Setting(containerEl)
      .setName("Include non-project chats")
      .setDesc("Also sync conversations not in any project (saved in _Unsorted).")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.includeProjectlessChats)
          .onChange(async (value) => { this.plugin.settings.includeProjectlessChats = value; await this.plugin.saveSettings(); })
      );

    new Setting(containerEl)
      .setName("Excluded tag words")
      .setDesc("Comma-separated words to never use as auto-tags (e.g. android, platform, demand).")
      .addText((text) =>
        text.setPlaceholder("android, platform, demand")
          .setValue(this.plugin.settings.excludeTagWords)
          .onChange(async (value) => {
            this.plugin.settings.excludeTagWords = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Sync now")
      .setDesc("Fetch all new conversations immediately.")
      .addButton((btn) => btn.setButtonText("Sync").setCta().onClick(() => this.plugin.runSync()));

    new Setting(containerEl)
      .setName("Full re-sync")
      .setDesc("Re-download and overwrite all notes.")
      .addButton((btn) => btn.setButtonText("Re-sync everything").setWarning().onClick(() => this.plugin.runSync(true)));

    if (this.plugin.settings.lastSyncedAt) {
      containerEl.createEl("p", {
        text: `Last synced: ${new Date(this.plugin.settings.lastSyncedAt).toLocaleString()}`,
        cls: "setting-item-description",
      });
    }
  }
}
