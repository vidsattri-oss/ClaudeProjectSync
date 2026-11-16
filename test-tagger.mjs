import { readFileSync } from "fs";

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
  "claude","human","assistant","question","response","message","based","however",
  "including","provide","think","want","might","likely","often","around","really",
  "actually","something","anything","nothing","everything","already","always","never",
  "example","sure","okay","great","hello","thanks","please","yes","absolutely",
  "artifact","artifacts","synced","requires","enterprise","note",
  "created","updated","index","project","chat",
]);

const ARTIFACT_RE = /`{3}[\r\n]+This block is not supported on your current device yet\.[\r\n]+`{3}/g;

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
    .filter(w => w.length >= 4 && !STOPWORDS.has(w));
}

function extractTags(title, bodyText, maxTags = 5) {
  const titleTokens = tokenise(title);
  const bodyTokens = tokenise(bodyText);
  const allTokens = [...titleTokens, ...bodyTokens];

  // Unigram frequencies
  const freq = new Map();
  for (const w of titleTokens) freq.set(w, (freq.get(w) ?? 0) + 3);
  for (const w of bodyTokens) freq.set(w, (freq.get(w) ?? 0) + 1);

  // Bigrams from all tokens
  const biFreq = new Map();
  for (let i = 0; i < allTokens.length - 1; i++) {
    const bg = `${allTokens[i]}-${allTokens[i+1]}`;
    biFreq.set(bg, (biFreq.get(bg) ?? 0) + 1);
  }

  // Title bigrams get no freq threshold
  const titleBigrams = new Set();
  for (let i = 0; i < titleTokens.length - 1; i++) {
    titleBigrams.add(`${titleTokens[i]}-${titleTokens[i+1]}`);
  }

  // --- DIAGNOSTICS ---
  console.log("\n=== Title tokens:", titleTokens);
  console.log("=== Title bigrams:", [...titleBigrams]);
  console.log("\n=== Top 20 unigrams by freq:");
  [...freq.entries()].sort((a,b) => b[1]-a[1]).slice(0,20)
    .forEach(([w,c]) => console.log(`  ${w}: ${c}`));
  console.log("\n=== Top 20 bigrams by freq:");
  [...biFreq.entries()].sort((a,b) => b[1]-a[1]).slice(0,20)
    .forEach(([bg,c]) => console.log(`  ${bg}: ${c} ${titleBigrams.has(bg) ? "(title)" : ""}`));

  // Phase 1: best bigrams
  const topBigrams = [];
  const bigramWords = new Set();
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

  // Phase 2: top unigrams not in any bigram
  const topUnigrams = [];
  const sortedUnigrams = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  for (const [w] of sortedUnigrams) {
    if (topBigrams.length + topUnigrams.length >= maxTags) break;
    if (bigramWords.has(w)) continue;
    topUnigrams.push(w);
  }

  return [...topBigrams, ...topUnigrams].map(t => `auto/${t}`);
}

// --- Run on actual vault file ---
const file = readFileSync(
  "C:/Users/satya/Documents/Obsidian/Claude Projects/home food/2026-06-20 Full stack senior engineer market research.md",
  "utf8"
);

// Strip frontmatter and pull title
const bodyNoFm = file.replace(/^---[\s\S]*?---\n/, "");
const titleMatch = bodyNoFm.match(/^# (.+)/m);
const title = titleMatch ? titleMatch[1] : "Untitled";

console.log("File title:", title);
const tags = extractTags(title, bodyNoFm);
console.log("\n=== FINAL TAGS:", tags);
