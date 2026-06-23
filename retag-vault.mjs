#!/usr/bin/env node
/**
 * retag-vault.mjs
 * Fetches all Claude projects + conversations, extracts tags, injects
 * Related sections with [[wiki links]] directly into vault files.
 * Run: node retag-vault.mjs
 */

import { readFileSync, writeFileSync, existsSync } from "fs";
import { join, basename } from "path";
import https from "https";

// ── Config ────────────────────────────────────────────────────────────────────
const SETTINGS   = JSON.parse(readFileSync("C:/Users/satya/Documents/Obsidian/.obsidian/plugins/claude-obsidian-sync/data.json", "utf8"));
const SESSION_KEY = SETTINGS.sessionKey;
const VAULT      = "C:/Users/satya/Documents/Obsidian/Claude Projects";
const MAX_TAGS   = 5;
const EXCLUDE    = new Set((SETTINGS.excludeTagWords || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean));

// ── Stopwords ─────────────────────────────────────────────────────────────────
const STOP = new Set([
  "a","about","after","again","all","also","am","an","and","any","are","as","at",
  "back","be","because","been","being","between","both","but","by","came","can",
  "come","could","day","did","different","does","doing","done","dont","each","end",
  "even","every","example","few","first","follow","for","found","from","get","give",
  "going","good","great","had","has","have","having","he","help","her","here","him",
  "his","home","how","into","its","just","know","large","let","like","long","look",
  "make","many","may","me","mean","more","most","much","my","need","never","new",
  "next","no","not","now","of","often","old","on","one","only","or","other","our",
  "out","over","own","people","put","right","said","same","say","see","she","should",
  "show","small","so","some","still","such","take","tell","than","that","the","their",
  "them","then","there","these","they","thing","this","those","through","time","to",
  "too","under","up","us","use","using","very","was","way","we","well","went","were",
  "what","when","where","which","while","who","will","with","work","would","year",
  "you","your",
  "claude","human","assistant","question","response","message","based","however",
  "including","provide","think","want","might","likely","often","around","really",
  "actually","something","anything","nothing","everything","already","always","never",
  "sure","okay","great","hello","thanks","please","yes","absolutely",
  "artifact","artifacts","synced","requires","enterprise","note",
  "created","updated","index","project","chat",
]);

// ── HTTP ──────────────────────────────────────────────────────────────────────
async function get(path) {
  const res = await fetch(`https://claude.ai${path}`, {
    headers: {
      "Cookie": `sessionKey=${SESSION_KEY}`,
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      "Referer": "https://claude.ai/",
      "Origin": "https://claude.ai",
      "sec-ch-ua": '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
      "sec-fetch-dest": "empty",
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-origin",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}`);
  return res.json();
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Tagger ────────────────────────────────────────────────────────────────────
const ARTIFACT_RE = /```[\r\n]+This block is not supported on your current device yet\.[\r\n]+```/g;

function tokenise(text) {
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
    .filter(w => w.length >= 4 && !STOP.has(w) && !EXCLUDE.has(w));
}

function extractTags(title, bodyText) {
  const titleToks = tokenise(title);
  const bodyToks  = tokenise(bodyText);
  const allToks   = [...titleToks, ...bodyToks];

  const freq = new Map();
  for (const w of titleToks) freq.set(w, (freq.get(w) ?? 0) + 3);
  for (const w of bodyToks)  freq.set(w, (freq.get(w) ?? 0) + 1);

  const biFreq = new Map();
  for (let i = 0; i < allToks.length - 1; i++) {
    const bg = `${allToks[i]}-${allToks[i+1]}`;
    biFreq.set(bg, (biFreq.get(bg) ?? 0) + 1);
  }

  const titleBigrams = new Set();
  for (let i = 0; i < titleToks.length - 1; i++)
    titleBigrams.add(`${titleToks[i]}-${titleToks[i+1]}`);

  const topBigrams = [], biWords = new Set();
  for (const [bg] of [...biFreq.entries()]
    .filter(([bg, cnt]) => titleBigrams.has(bg) || cnt >= 2)
    .sort((a, b) => b[1] - a[1])) {
    if (topBigrams.length >= Math.ceil(MAX_TAGS / 2)) break;
    const parts = bg.split("-");
    if (parts.some(p => biWords.has(p))) continue;
    topBigrams.push(bg);
    parts.forEach(p => biWords.add(p));
  }

  const topUnigrams = [];
  for (const [w] of [...freq.entries()].sort((a, b) => b[1] - a[1])) {
    if (topBigrams.length + topUnigrams.length >= MAX_TAGS) break;
    if (biWords.has(w)) continue;
    topUnigrams.push(w);
  }

  return [...topBigrams, ...topUnigrams].map(t => `auto/${t}`);
}

// ── Frontmatter ───────────────────────────────────────────────────────────────
const FM_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

function injectFrontmatter(content, tags, conv, projectName) {
  const body = content.replace(FM_RE, "");
  const fm = [
    "---",
    `created: ${conv.created_at.slice(0,10)}`,
    `updated: ${conv.updated_at.slice(0,10)}`,
    `id: "${conv.uuid}"`,
    projectName ? `project: "${projectName}"` : null,
    tags.length ? `tags:\n${tags.map(t => `  - ${t}`).join("\n")}` : null,
    "---\n",
  ].filter(Boolean).join("\n");
  return fm + body;
}

function injectRelated(content, links) {
  const START = "<!-- claude-related-start -->";
  const END   = "<!-- claude-related-end -->";
  const section = links.length
    ? `\n\n${START}\n## Related\n\n${links.join("\n")}\n${END}`
    : "";
  const si = content.indexOf(START);
  const ei = content.indexOf(END);
  if (si !== -1 && ei !== -1) return content.slice(0, si).trimEnd() + section;
  return content.trimEnd() + section;
}

function safeFilename(name) {
  return name.replace(/[\\/*?:"<>|#^[\]]/g, "-").trim().slice(0, 200);
}

function readExistingTags(content) {
  const m = content.match(/^tags:\n((?:  - .+\n)*)/m);
  if (!m) return [];
  return [...m[1].matchAll(/  - (.+)/g)].map(x => x[1]);
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const orgs = await get("/api/organizations");
  const org  = orgs[0].uuid;
  console.log(`Org: ${org}`);

  const projects = await get(`/api/organizations/${org}/projects`);
  const allNotes = []; // { filePath, displayName, tags }

  for (const proj of projects) {
    const projFolder = join(VAULT, safeFilename(proj.name || "Unnamed"));
    console.log(`\nProject: ${proj.name}`);

    // Paginate conversations
    const convs = [];
    let offset = 0;
    while (true) {
      const data = await get(`/api/organizations/${org}/projects/${proj.uuid}/conversations?limit=100&offset=${offset}`);
      const page = Array.isArray(data) ? data : data?.conversations ?? [];
      convs.push(...page);
      if (page.length < 100) break;
      offset += 100;
    }
    console.log(`  ${convs.length} conversations`);

    for (const conv of convs) {
      const title    = safeFilename(conv.name?.trim() || "Untitled");
      const date     = conv.updated_at.slice(0, 10);
      const filePath = join(projFolder, `${date} ${title}.md`);

      if (!existsSync(filePath)) { process.stdout.write("_"); continue; }

      // Fetch messages
      let messages = [];
      try {
        const data = await get(`/api/organizations/${org}/chat_conversations/${conv.uuid}?tree=True&rendering_mode=raw`);
        const all  = data.chat_messages ?? [];
        if (all.length) {
          const byId = new Map(all.map(m => [m.uuid, m]));
          const path = [];
          let cur = byId.get(data.current_leaf_message_uuid);
          while (cur) { path.unshift(cur); cur = byId.get(cur.parent_message_uuid); }
          messages = path.length ? path : all;
        }
      } catch (e) { process.stdout.write("!"); await sleep(500); continue; }

      const bodyText = messages.map(m => m.text ?? "").join("\n");
      const tags     = extractTags(conv.name?.trim() || "Untitled", bodyText);

      const oldContent = readFileSync(filePath, "utf8");
      const newContent = injectFrontmatter(oldContent, tags, conv, proj.name);
      writeFileSync(filePath, newContent, "utf8");

      allNotes.push({ filePath, displayName: conv.name?.trim() || "Untitled", tags });
      process.stdout.write(".");
      await sleep(200);
    }
  }

  console.log(`\n\nBuilding cross-links across ${allNotes.length} notes…`);

  // Cross-link: for each note find others sharing tags
  for (const note of allNotes) {
    if (!note.tags.length) continue;

    const scored = allNotes
      .filter(o => o.filePath !== note.filePath)
      .map(o => ({ o, shared: note.tags.filter(t => o.tags.includes(t)) }))
      .filter(({ shared }) => shared.length > 0)
      .sort((a, b) => b.shared.length - a.shared.length)
      .slice(0, 5);

    if (!scored.length) continue;

    const links = scored.map(({ o, shared }) => {
      const linkTarget = basename(o.filePath, ".md");
      const sharedStr  = shared.map(t => t.replace("auto/", "")).join(", ");
      return `- [[${linkTarget}|${o.displayName}]] — *${sharedStr}*`;
    });

    const content = readFileSync(note.filePath, "utf8");
    const updated = injectRelated(content, links);
    if (updated !== content) writeFileSync(note.filePath, updated, "utf8");
    process.stdout.write("·");
  }

  console.log("\n\nDone.");
}

main().catch(err => { console.error(err.message); process.exit(1); });
