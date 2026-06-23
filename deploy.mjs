import { copyFileSync, existsSync } from "fs";

const VAULT_PLUGIN = "C:/Users/satya/Documents/Obsidian/.obsidian/plugins/claude-obsidian-sync";

if (!existsSync(VAULT_PLUGIN)) {
  console.log("Plugin folder not found, skipping deploy.");
  process.exit(0);
}

copyFileSync("main.js", `${VAULT_PLUGIN}/main.js`);
copyFileSync("manifest.json", `${VAULT_PLUGIN}/manifest.json`);
console.log(`Deployed to ${VAULT_PLUGIN}`);
