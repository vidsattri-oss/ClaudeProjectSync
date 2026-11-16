import { readFileSync } from "fs";

const data = JSON.parse(readFileSync("C:/Users/satya/Documents/Obsidian/claude-debug.json", "utf8"));
const msgs = data.chat_messages ?? [];

console.log("Messages count:", msgs.length);
msgs.forEach((m, i) => {
  console.log(`\n[${i}] sender=${m.sender} text_length=${m.text?.length ?? "NULL"}`);
  console.log("  text preview:", JSON.stringify(m.text?.slice(0, 80)));
});

function cleanText(text) {
  return text
    .replace(/`{3}[\r\n]+This block is not supported on your current device yet\.[\r\n]+`{3}/g, "> *[Artifact]*")
    .trim();
}

console.log("\n\n=== RENDERED OUTPUT ===\n");
const body = msgs
  .filter(msg => msg.text?.trim())
  .map(msg => {
    const speaker = msg.sender === "human" ? "### You" : "### Claude";
    const text = cleanText(msg.text ?? "");
    return `${speaker}\n\n${text}`;
  })
  .join("\n\n---\n\n");

console.log(body.slice(0, 2000));
