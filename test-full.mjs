import https from "https";

const KEY = process.argv[2];
if (!KEY) { console.error("Usage: node test-full.mjs <sessionKey>"); process.exit(1); }

function get(path) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "claude.ai",
      path,
      method: "GET",
      headers: {
        "Cookie": `sessionKey=${KEY}`,
        "Content-Type": "application/json",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
        "Referer": "https://claude.ai/",
        "Origin": "https://claude.ai",
        "sec-ch-ua": '"Chromium";v="137", "Google Chrome";v="137"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"Windows"',
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "Connection": "keep-alive",
      },
    }, (res) => {
      let body = "";
      res.on("data", c => body += c);
      res.on("end", () => {
        if (res.headers["content-type"]?.includes("text/html")) {
          resolve({ status: res.statusCode, data: null, error: "Cloudflare block (HTML response)" });
          return;
        }
        try { resolve({ status: res.statusCode, data: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, data: null, error: body.slice(0, 200) }); }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function log(label, value) {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`${label}`);
  console.log("=".repeat(60));
  console.log(JSON.stringify(value, null, 2).slice(0, 2000));
}

// ── Step 1: Orgs ──────────────────────────────────────────────
const orgsRes = await get("/api/organizations");
if (orgsRes.error) { console.error("ORGS FAILED:", orgsRes.error); process.exit(1); }
const orgs = orgsRes.data;
const orgId = Array.isArray(orgs) ? orgs[0]?.uuid : orgs?.uuid;
console.log(`\n✓ Orgs: ${Array.isArray(orgs) ? orgs.length : 1} found, using: ${orgId}`);

// ── Step 2: Projects ──────────────────────────────────────────
const projRes = await get(`/api/organizations/${orgId}/projects`);
if (projRes.error) { console.error("PROJECTS FAILED:", projRes.error); }
else {
  const projs = Array.isArray(projRes.data) ? projRes.data : projRes.data?.projects ?? [];
  console.log(`✓ Projects: ${projs.length} found`);
  if (projs[0]) {
    console.log(`  First project: "${projs[0].name}" (${projs[0].uuid})`);

    // Step 3: Project conversations
    const pcRes = await get(`/api/organizations/${orgId}/projects/${projs[0].uuid}/conversations`);
    if (pcRes.error) { console.error("PROJECT CONVS FAILED:", pcRes.error); }
    else {
      const pc = Array.isArray(pcRes.data) ? pcRes.data : pcRes.data?.conversations ?? [];
      console.log(`✓ Project "${projs[0].name}" conversations: ${pc.length}`);
      if (pc[0]) log("First project conversation shape", pc[0]);
    }
  }
}

// ── Step 4: All conversations ─────────────────────────────────
const allRes = await get(`/api/organizations/${orgId}/chat_conversations?limit=10&offset=0`);
if (allRes.error) { console.error("ALL CONVS FAILED:", allRes.error); }
else {
  const all = Array.isArray(allRes.data) ? allRes.data : allRes.data?.conversations ?? [];
  console.log(`\n✓ All conversations (first 10): ${all.length}`);
  if (all[0]) log("First conversation shape", all[0]);

  // ── Step 5: Conversation messages (try several variants) ──────
  if (all[0]) {
    const convId = all[0].uuid;
    console.log(`\nFetching messages for conv: ${convId}`);

    const variants = [
      `/api/organizations/${orgId}/chat_conversations/${convId}`,
      `/api/organizations/${orgId}/chat_conversations/${convId}?tree=True&rendering_mode=raw`,
      `/api/organizations/${orgId}/chat_conversations/${convId}?rendering_mode=raw`,
    ];

    for (const path of variants) {
      const r = await get(path);
      const label = path.includes("?") ? path.split("?")[1] : "(no params)";
      if (r.error) {
        console.log(`\n✗ [${label}]: ${r.error}`);
      } else {
        const msgs = r.data?.chat_messages;
        console.log(`\n✓ [${label}]: chat_messages = ${Array.isArray(msgs) ? `Array(${msgs.length})` : msgs}`);
        if (Array.isArray(msgs) && msgs.length > 0) {
          log(`Message[0] full structure [${label}]`, msgs[0]);
          if (msgs[1]) log(`Message[1] full structure [${label}]`, msgs[1]);
        }
      }
      // small delay between requests
      await new Promise(r => setTimeout(r, 500));
    }
  }
}
