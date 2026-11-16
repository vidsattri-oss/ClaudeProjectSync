import https from "https";

const SESSION_KEY = process.argv[2];
if (!SESSION_KEY) {
  console.error("Usage: node test-api.mjs <sessionKey>");
  process.exit(1);
}

function get(path) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: "claude.ai",
      path,
      method: "GET",
      headers: {
        Cookie: `sessionKey=${SESSION_KEY}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Referer: "https://claude.ai/",
        Origin: "https://claude.ai",
      },
    };
    const req = https.request(options, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, data: body });
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function inspect(label, data) {
  console.log(`\n=== ${label} ===`);
  if (Array.isArray(data)) {
    console.log(`Array of ${data.length} items`);
    if (data[0]) console.log("First item keys:", Object.keys(data[0]));
  } else if (typeof data === "object" && data !== null) {
    console.log("Object keys:", Object.keys(data));
    for (const [k, v] of Object.entries(data)) {
      if (Array.isArray(v)) console.log(`  ${k}: Array(${v.length})`);
      else console.log(`  ${k}:`, typeof v === "string" ? v.slice(0, 80) : v);
    }
  } else {
    console.log(String(data).slice(0, 500));
  }
}

async function main() {
  // Step 1: orgs
  const orgs = await get("/api/organizations");
  inspect("GET /api/organizations", orgs.data);
  if (orgs.status !== 200) { console.error("Status:", orgs.status); process.exit(1); }

  const orgId = Array.isArray(orgs.data) ? orgs.data[0]?.uuid : orgs.data?.uuid;
  console.log("\nOrg ID:", orgId);
  if (!orgId) { console.error("Could not find org ID"); process.exit(1); }

  // Step 2: projects
  const projects = await get(`/api/organizations/${orgId}/projects`);
  inspect(`GET /api/organizations/${orgId}/projects`, projects.data);

  // Step 3: all conversations
  const convs = await get(`/api/organizations/${orgId}/chat_conversations?limit=5`);
  inspect(`GET /api/organizations/${orgId}/chat_conversations?limit=5`, convs.data);

  // Step 4: first conversation messages (if any)
  const convList = Array.isArray(convs.data) ? convs.data : convs.data?.conversations;
  if (convList?.length) {
    const firstId = convList[0].uuid;
    const msgs = await get(`/api/organizations/${orgId}/chat_conversations/${firstId}?tree=True&rendering_mode=raw`);
    inspect(`GET /chat_conversations/${firstId}`, msgs.data);
  }
}

main().catch(console.error);
