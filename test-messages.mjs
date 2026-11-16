import https from "https";
const KEY = "REDACTED_RESTORE_FROM_SECURE_STORAGE";
const ORG = "c8a3b6e0-b62f-41f7-92eb-4f328690e63d";
const CONV = "0f070c44-a258-4a7c-8e7f-32e9628951a8";

function get(path) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "claude.ai", path, method: "GET",
      headers: {
        Cookie: `sessionKey=${KEY}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
        Referer: "https://claude.ai/",
        Origin: "https://claude.ai",
      }
    }, (res) => {
      let body = "";
      res.on("data", c => body += c);
      res.on("end", () => resolve(JSON.parse(body)));
    });
    req.on("error", reject);
    req.end();
  });
}

const data = await get(`/api/organizations/${ORG}/chat_conversations/${CONV}?tree=True&rendering_mode=raw`);
const msgs = data.chat_messages;
console.log("Total messages:", msgs.length);
msgs.forEach((m, i) => {
  const contentType = m.content === null ? "null" : m.content === undefined ? "undefined" : Array.isArray(m.content) ? `Array(${m.content.length})` : typeof m.content;
  console.log(`\nMessage ${i}: role=${m.role}, content=${contentType}`);
  if (Array.isArray(m.content)) {
    m.content.forEach((b, j) => console.log(`  block ${j}: type=${b.type}`));
  } else if (typeof m.content === "string") {
    console.log("  text:", m.content.slice(0, 80));
  }
});
