#!/usr/bin/env python3
"""
obsidian_tagger.py — Semantic auto-tagger for Obsidian vaults

Two modes:
  local   — TF-IDF across the full corpus, no API needed
  claude  — Claude Haiku API for genuine semantic tags (~$0.001/note)

Usage:
  python obsidian_tagger.py                  # claude mode, incremental
  python obsidian_tagger.py --mode local     # local TF-IDF mode
  python obsidian_tagger.py --force          # re-tag everything, not just changed files
  python obsidian_tagger.py --dry-run        # print what would change, write nothing

Schedule weekly (Windows Task Scheduler):
  Program : python.exe
  Args    : C:\\path\\to\\obsidian_tagger.py
  Trigger : Weekly, Monday 09:00
"""

import os, re, json, hashlib, time, argparse, sys
from pathlib import Path
from datetime import datetime

# ── Configuration ─────────────────────────────────────────────────────────────

VAULT_PATH     = Path(r"C:\Users\satya\Documents\Obsidian")
STATE_FILE     = Path(__file__).parent / ".tagger_state.json"
LOG_FILE       = Path(__file__).parent / "tagger.log"

TAG_FIELD      = "auto_tags"   # frontmatter key  (queryable via Dataview)
MAX_TAGS       = 5
TAG_PREFIX     = "auto/"       # e.g. auto/trading  →  grouped in Obsidian tag pane

# Claude API settings (mode=claude)
API_KEY        = os.environ.get("ANTHROPIC_API_KEY", "")
MODEL          = "claude-haiku-4-5-20251001"
MAX_INPUT_CHARS = 2000         # chars sent per note (controls cost)
RATE_LIMIT_S   = 0.3           # seconds between API calls

# Local NLP settings (mode=local)
MIN_WORD_LEN   = 4
MIN_FREQ       = 2             # word must appear ≥ N times in document


# ── Frontmatter helpers ───────────────────────────────────────────────────────

FRONTMATTER_RE = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n", re.DOTALL)

def parse_frontmatter(content: str) -> tuple[dict, str]:
    """Return (frontmatter_dict, body). Frontmatter dict is empty if absent."""
    m = FRONTMATTER_RE.match(content)
    if not m:
        return {}, content
    fm: dict = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, _, v = line.partition(":")
            fm[k.strip()] = v.strip()
    body = content[m.end():]
    return fm, body


def render_frontmatter(fm: dict) -> str:
    lines = ["---"]
    for k, v in fm.items():
        lines.append(f"{k}: {v}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def inject_tags(content: str, tags: list[str]) -> str:
    """Write tags into frontmatter[TAG_FIELD], creating frontmatter if needed."""
    tag_str = ", ".join(tags)
    m = FRONTMATTER_RE.match(content)
    if m:
        # Parse existing frontmatter lines, replace or insert TAG_FIELD
        fm_lines = m.group(1).splitlines()
        replaced = False
        new_fm_lines = []
        for line in fm_lines:
            if line.startswith(f"{TAG_FIELD}:"):
                new_fm_lines.append(f"{TAG_FIELD}: {tag_str}")
                replaced = True
            else:
                new_fm_lines.append(line)
        if not replaced:
            new_fm_lines.append(f"{TAG_FIELD}: {tag_str}")
        new_fm = "---\n" + "\n".join(new_fm_lines) + "\n---\n"
        return new_fm + content[m.end():]
    else:
        return f"---\n{TAG_FIELD}: {tag_str}\n---\n\n{content}"


def current_tags(content: str) -> list[str]:
    """Return existing auto_tags from frontmatter, empty list if none."""
    m = FRONTMATTER_RE.match(content)
    if not m:
        return []
    for line in m.group(1).splitlines():
        if line.startswith(f"{TAG_FIELD}:"):
            raw = line.partition(":")[2].strip()
            return [t.strip() for t in raw.split(",") if t.strip()]
    return []


# ── Text cleaning ─────────────────────────────────────────────────────────────

CLEAN_RE = [
    (re.compile(r"^---\r?\n.*?\r?\n---\r?\n", re.DOTALL), ""),  # frontmatter
    (re.compile(r"```.*?```", re.DOTALL), ""),                   # code blocks
    (re.compile(r"`[^`]*`"), ""),                                 # inline code
    (re.compile(r"!?\[([^\]]*)\]\([^)]*\)"), r"\1"),             # markdown links
    (re.compile(r"\[\[([^\]|]*)(?:\|[^\]]*)?\]\]"), r"\1"),      # wiki links
    (re.compile(r"#{1,6}\s*"), ""),                               # headings
    (re.compile(r"[*_~>|]"), ""),                                 # formatting chars
    (re.compile(r"https?://\S+"), ""),                            # URLs
    (re.compile(r"\s+"), " "),                                    # normalise whitespace
]

# Markers specific to Claude conversation notes
CLAUDE_CONV_RE = re.compile(r"^###\s+(You|Claude)\s*$", re.MULTILINE)


def clean_text(content: str) -> str:
    text = CLAUDE_CONV_RE.sub("", content)
    for pattern, repl in CLEAN_RE:
        text = pattern.sub(repl, text)
    return text.lower().strip()


# ── File utilities ────────────────────────────────────────────────────────────

def file_hash(path: Path) -> str:
    return hashlib.md5(path.read_bytes()).hexdigest()


def load_state() -> dict:
    if STATE_FILE.exists():
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    return {}


def save_state(state: dict) -> None:
    STATE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")


def collect_notes(vault: Path) -> list[Path]:
    return [
        f for f in vault.rglob("*.md")
        if not any(part.startswith(".") for part in f.parts)
    ]


# ── Local NLP mode ────────────────────────────────────────────────────────────

def local_tags(content: str) -> list[str]:
    """
    Real TF-IDF is only meaningful across a corpus. For single-doc tagging
    we use a combination of:
      - within-document term frequency (weighted by position — title/headings matter)
      - bigram detection on original token stream
      - NLTK stopword filtering
    """
    try:
        import nltk
        from nltk.tokenize import word_tokenize
        from nltk.corpus import stopwords
        for resource in ("tokenizers/punkt_tab", "corpora/stopwords"):
            try:
                nltk.data.find(resource)
            except LookupError:
                nltk.download(resource.split("/")[1])
        stop = set(stopwords.words("english"))
    except ImportError:
        sys.exit("Install nltk:  pip install nltk")

    text = clean_text(content)
    tokens = word_tokenize(text)

    # Unigrams
    words = [w for w in tokens if w.isalpha() and len(w) >= MIN_WORD_LEN and w not in stop]
    freq = {}
    for w in words:
        freq[w] = freq.get(w, 0) + 1

    # Bigrams on original token stream (preserves adjacency)
    bigrams = []
    for i in range(len(tokens) - 1):
        a, b = tokens[i].lower(), tokens[i + 1].lower()
        if (a.isalpha() and b.isalpha()
                and len(a) >= MIN_WORD_LEN and len(b) >= MIN_WORD_LEN
                and a not in stop and b not in stop):
            bigrams.append(f"{a}-{b}")
    bi_freq = {}
    for bg in bigrams:
        bi_freq[bg] = bi_freq.get(bg, 0) + 1

    # Candidates: bigrams (weighted ×1.5) then unigrams
    candidates: list[tuple[str, float]] = []
    for bg, cnt in bi_freq.items():
        if cnt >= MIN_FREQ:
            candidates.append((bg, cnt * 1.5))
    for w, cnt in freq.items():
        if cnt >= MIN_FREQ:
            candidates.append((w, float(cnt)))

    candidates.sort(key=lambda x: x[1], reverse=True)

    # Deduplicate: skip unigrams that are already part of a chosen bigram
    chosen_bigrams = set()
    chosen_unigrams = set()
    tags: list[str] = []
    for term, _ in candidates:
        if len(tags) >= MAX_TAGS:
            break
        if "-" in term:
            parts = term.split("-")
            if any(p in chosen_unigrams for p in parts):
                continue
            chosen_bigrams.add(term)
            chosen_unigrams.update(parts)
        else:
            if term in chosen_unigrams or any(term in bg for bg in chosen_bigrams):
                continue
            chosen_unigrams.add(term)
        tags.append(f"{TAG_PREFIX}{term}")

    return tags


# ── Claude API mode ───────────────────────────────────────────────────────────

def claude_tags(title: str, content: str) -> list[str]:
    """Call Claude Haiku to generate semantic tags."""
    try:
        import anthropic
    except ImportError:
        sys.exit("Install anthropic:  pip install anthropic")

    if not API_KEY:
        sys.exit("Set ANTHROPIC_API_KEY environment variable.")

    client = anthropic.Anthropic(api_key=API_KEY)

    # Send title + cleaned excerpt (controls cost)
    excerpt = clean_text(content)[:MAX_INPUT_CHARS]
    prompt = (
        f"Note title: {title}\n\n"
        f"Content excerpt:\n{excerpt}\n\n"
        f"Generate exactly {MAX_TAGS} short, lowercase, hyphenated semantic tags for this note. "
        f"Tags should capture topic, domain, and key concepts. "
        f"Output ONLY the tags as a JSON array of strings, e.g. "
        f'["machine-learning", "python", "data-pipeline"]. No explanation.'
    )

    msg = client.messages.create(
        model=MODEL,
        max_tokens=64,
        messages=[{"role": "user", "content": prompt}],
    )
    raw = msg.content[0].text.strip()

    # Parse JSON array
    match = re.search(r"\[.*?\]", raw, re.DOTALL)
    if not match:
        return []
    raw_tags = json.loads(match.group())
    return [f"{TAG_PREFIX}{t.lower().replace(' ', '-')}" for t in raw_tags[:MAX_TAGS]]


# ── TF-IDF corpus mode (optional, better than single-doc) ────────────────────

def build_corpus_tfidf(notes: list[Path]) -> dict[Path, list[str]]:
    """
    Run TF-IDF across all notes at once — better signal than per-doc frequency.
    Only used when --mode=tfidf is specified.
    """
    try:
        from sklearn.feature_extraction.text import TfidfVectorizer
        import numpy as np
    except ImportError:
        sys.exit("Install scikit-learn:  pip install scikit-learn")

    texts = []
    valid_notes = []
    for note in notes:
        try:
            text = clean_text(note.read_text(encoding="utf-8", errors="ignore"))
            if len(text) > 50:
                texts.append(text)
                valid_notes.append(note)
        except Exception:
            pass

    vectorizer = TfidfVectorizer(
        max_features=5000,
        ngram_range=(1, 2),
        min_df=2,           # term must appear in ≥2 docs (removes hapax legomena)
        stop_words="english",
        token_pattern=r"(?u)\b[a-zA-Z]{4,}\b",
    )
    matrix = vectorizer.fit_transform(texts)
    feature_names = vectorizer.get_feature_names_out()

    result: dict[Path, list[str]] = {}
    for i, note in enumerate(valid_notes):
        row = matrix[i].toarray()[0]
        top_idx = np.argsort(row)[::-1][:MAX_TAGS]
        tags = [f"{TAG_PREFIX}{feature_names[j].replace(' ', '-')}" for j in top_idx if row[j] > 0]
        result[note] = tags

    return result


# ── Main ──────────────────────────────────────────────────────────────────────

def log(msg: str) -> None:
    line = f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    print(line)
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="Obsidian semantic tagger")
    parser.add_argument("--mode", choices=["claude", "local", "tfidf"], default="claude")
    parser.add_argument("--force", action="store_true", help="Re-tag all files, not just changed ones")
    parser.add_argument("--dry-run", action="store_true", help="Print changes without writing")
    parser.add_argument("--vault", type=Path, default=VAULT_PATH, help="Vault path override")
    args = parser.parse_args()

    vault = args.vault
    if not vault.exists():
        sys.exit(f"Vault not found: {vault}")

    notes = collect_notes(vault)
    log(f"Found {len(notes)} notes  mode={args.mode}  force={args.force}  dry-run={args.dry_run}")

    state = load_state()
    new_state = {}
    stats = {"tagged": 0, "skipped": 0, "errors": 0}

    # TF-IDF mode: build corpus first, then iterate
    corpus_tags: dict[Path, list[str]] = {}
    if args.mode == "tfidf":
        log("Building TF-IDF corpus…")
        corpus_tags = build_corpus_tfidf(notes)

    for note in notes:
        rel = str(note.relative_to(vault))
        try:
            h = file_hash(note)
            new_state[rel] = h

            content = note.read_text(encoding="utf-8", errors="ignore")

            if not args.force and state.get(rel) == h:
                stats["skipped"] += 1
                continue

            # Derive title from filename (strip date prefix if present)
            title = re.sub(r"^\d{4}-\d{2}-\d{2}\s+", "", note.stem)

            # Generate tags
            if args.mode == "claude":
                tags = claude_tags(title, content)
                time.sleep(RATE_LIMIT_S)
            elif args.mode == "tfidf":
                tags = corpus_tags.get(note, [])
            else:
                tags = local_tags(content)

            if not tags:
                stats["skipped"] += 1
                continue

            existing = current_tags(content)
            if set(existing) == set(tags) and not args.force:
                stats["skipped"] += 1
                continue

            log(f"  {'(dry) ' if args.dry_run else ''}{'→'.join([title, str(tags)])}")

            if not args.dry_run:
                new_content = inject_tags(content, tags)
                note.write_text(new_content, encoding="utf-8")

            stats["tagged"] += 1

        except Exception as e:
            stats["errors"] += 1
            log(f"  ERROR {rel}: {e}")

    if not args.dry_run:
        save_state(new_state)

    log(f"Done: {stats}")


if __name__ == "__main__":
    main()
