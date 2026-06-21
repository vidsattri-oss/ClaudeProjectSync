# Claude Projects Sync — Obsidian Plugin

Sync all your **Claude.ai project conversations** into Obsidian as searchable markdown notes, automatically on every startup.

---

## Features

- Syncs all Claude projects and their conversations into organised folders
- Only downloads new/changed notes — skips already-saved ones
- Optional: sync non-project chats into `_Unsorted`
- Auto-syncs when Obsidian launches
- Ribbon button + command palette for manual sync
- Full re-sync option to refresh all notes

---

## Getting Your Session Key

The plugin uses your existing Claude.ai login — no API key required.

1. Open Chrome and go to [claude.ai](https://claude.ai)
2. Open DevTools: `F12` → **Application** tab → **Cookies** → `https://claude.ai`
3. Find the cookie named **`sessionKey`**
4. Copy the **Value** column (starts with `sk-ant-sid01-…`)
5. Paste it into the plugin settings

> Your session key is stored locally in your Obsidian vault data and never leaves your machine.

---

## Installation

### From Obsidian Community Plugins (once published)

1. Settings → Community Plugins → Browse
2. Search **"Claude Projects Sync"**
3. Install → Enable

### Manual / Local Development

```bash
# 1. Clone the repo
git clone https://github.com/vidsattri-oss/ClaudeProjectSync
cd claude-obsidian-sync

# 2. Install dependencies
npm install

# 3. Build
npm run build

# 4. Copy to your vault
cp main.js manifest.json YOUR_VAULT/.obsidian/plugins/claude-obsidian-sync/
```

Then enable it in Obsidian: Settings → Community Plugins → toggle on **Claude Projects Sync**.

---

## Vault Structure

```
Claude Projects/
  My Project/
    _index.md              ← project metadata
    2026-06-20 Chat title.md
    2026-06-19 Another chat.md
  Another Project/
    ...
  _Unsorted/               ← non-project chats (if enabled)
    ...
```

---

## Settings

| Setting | Description |
|---------|-------------|
| Session key | Your `sessionKey` cookie from claude.ai |
| Sync folder | Vault folder to save notes in (default: `Claude Projects`) |
| Sync on startup | Auto-sync every time Obsidian opens |
| Include non-project chats | Also sync conversations not in any project |

---

## Publishing to Obsidian Community Plugins

1. Push your repo to GitHub (must be public)
2. Create a release tagged `1.0.0` with `main.js`, `manifest.json`, `styles.css` as release assets
3. Fork [obsidian-releases](https://github.com/obsidianmd/obsidian-releases)
4. Add your plugin to `community-plugins.json`
5. Open a PR — Obsidian team reviews within 1-4 weeks

Full guide: https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin

---

## Limitations

- Uses claude.ai's **internal (unofficial) API** — may break if Anthropic changes endpoints
- Session keys expire; you'll need to refresh yours occasionally
- Desktop-only (Obsidian mobile doesn't support the required APIs)

When Anthropic releases an official Conversations API, the plugin will be updated to use it.

---

## Contributing

PRs welcome. The main file is `main.ts` — see inline comments for the API client and sync logic.

## License

MIT
