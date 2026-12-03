// Local test server: `pnpm dev`  (or `node dev/serve.mjs`)
//
// - Serves the app at http://localhost:5173 (PORT=xxxx to change).
// - Points the app at your LOCAL Supabase (from `pnpm db:start`), never the online one:
//   js/config.js is replaced on the fly with the local URL and key.
// - Runs the Worker's /api/push endpoints in-process, so phone notifications can be
//   tested too. Keys live in .dev.vars (made automatically, never committed).
// No packages to install: plain Node 18+.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 5173);
const BOOT = Date.now().toString(36);
const LOCAL_SECRET = "local-dev-secret";      // same value as supabase/seed.sql

/* ---------------------------------------------------------------- local Supabase */

function localSupabase() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_KEY) {
    return { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_KEY };
  }
  let out = "";
  try {
    out = execSync("npx --yes supabase status -o env", { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", shell: true });
  } catch (e) {
    console.error("\n  Local Supabase is not running. Start it first with:  pnpm db:start\n" +
      "  (needs Docker Desktop running)\n");
    process.exit(1);
  }
  const env = {};
  out.split(/\r?\n/).forEach((line) => {
    const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (m) { env[m[1]] = m[2]; }
  });
  const url = env.API_URL || "http://127.0.0.1:54321";
  const key = env.PUBLISHABLE_KEY || env.ANON_KEY;
  if (!key) { console.error("Could not read the local Supabase key from `supabase status`."); process.exit(1); }
  if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(url)) {
    console.error("Refusing to start: `supabase status` did not return a LOCAL address (" + url + ")."); process.exit(1);
  }
  return { url, key };
}

/* ---------------------------------------------------------------- .dev.vars */

async function devVars() {
  const file = path.join(root, ".dev.vars");
  if (!fs.existsSync(file)) {
    const { makeVapidKeys } = await import(pathToFileURL(path.join(root, "worker", "vapid-keys.mjs")).href);
    const k = await makeVapidKeys();
    fs.writeFileSync(file,
      "# Local only - never commit. Used by `pnpm dev` (and `wrangler dev`).\n" +
      "VAPID_PUBLIC_KEY=" + k.publicKey + "\nVAPID_PRIVATE_KEY=" + k.privateKey + "\n" +
      "PUSH_SECRET=" + LOCAL_SECRET + "\nVAPID_SUBJECT=https://mohamed-badr-nine.vercel.app\n");
    console.log("  made .dev.vars with new local notification keys");
  }
  const vars = {};
  fs.readFileSync(file, "utf8").split(/\r?\n/).forEach((l) => {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*)\s*$/.exec(l);
    if (m) { vars[m[1]] = m[2].replace(/^"|"$/g, ""); }
  });
  return vars;
}

/* ---------------------------------------------------------------- server */

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".jpg": "image/jpeg", ".woff2": "font/woff2"
};
const HIDDEN = /^\/(supabase|worker|dev|node_modules|\.git|\.wrangler)(\/|$)|^\/\.dev\.vars$|^\/\.env/;

async function main() {
  const sb = localSupabase();
  const vars = await devVars();
  const workerEnv = Object.assign({ SUPABASE_URL: sb.url, SUPABASE_KEY: sb.key }, vars);
  const worker = (await import(pathToFileURL(path.join(root, "worker", "keepalive.js")).href)).default;

  const configJs =
    "/* LOCAL TEST CONFIG - served by dev/serve.mjs; the real js/config.js is untouched. */\n" +
    "window.HANDOVER_CONFIG = " + JSON.stringify({
      supabaseUrl: sb.url, supabaseKey: sb.key, loginDomain: "plant-handover.app", photoMaxSide: 1600, local: true
    }, null, 2) + ";\n" +
    "console.info('%cPlant Handover - LOCAL database " + sb.url + "', 'background:#b45309;color:#fff;padding:2px 6px;border-radius:4px');\n";

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost:" + PORT);
      if (url.pathname.startsWith("/api/")) {
        const body = req.method === "GET" || req.method === "HEAD" ? undefined : await new Promise((ok) => {
          const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => ok(Buffer.concat(chunks)));
        });
        const request = new Request(url.href, { method: req.method, headers: req.headers, body });
        const pending = [];
        const response = await worker.fetch(request, Object.assign({ ASSETS: { fetch: () => new Response("", { status: 404 }) } }, workerEnv),
          { waitUntil: (p) => pending.push(Promise.resolve(p).then((r) => r && console.log("  push result", JSON.stringify(r)), (e) => console.log("  push error", e))) });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        console.log("  " + req.method + " " + url.pathname + " -> " + response.status);
        return;
      }
      let p = decodeURIComponent(url.pathname);
      if (p === "/") { p = "/index.html"; }
      if (HIDDEN.test(p)) { res.writeHead(404).end("not found"); return; }
      if (p === "/js/config.js") {
        res.writeHead(200, { "Content-Type": TYPES[".js"], "Cache-Control": "no-store" }).end(configJs); return;
      }
      const file = path.join(root, p);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end("not found"); return;
      }
      let data = fs.readFileSync(file);
      if (p === "/sw.js") {      // a new app version each time the dev server starts
        data = Buffer.from(data.toString("utf8").replace(/var VERSION = "[^"]*";/, 'var VERSION = "dev-' + BOOT + '";'));
      }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(data);
    } catch (e) {
      console.error(e);
      res.writeHead(500).end("error");
    }
  });
  server.listen(PORT, () => {
    console.log("\n  Plant Handover - LOCAL test");
    console.log("  App:       http://localhost:" + PORT);
    console.log("  Database:  " + sb.url + "  (Studio: http://127.0.0.1:54323)");
    console.log("  The online database is not used.\n");
  });
}

main();
