// Plant Handover - backup of the ONLINE database, without opening the app.
//
//   node tools/online-backup.mjs <output folder>
//
// Signs in as an administrator and writes two folders, using the app's own
// export code (js/move.js), so the files are exactly what the app itself makes:
//   HandoverData_<date>          - opens in the local (shared-folder) app: Choose folder
//   Plant_Handover_backup_<date> - plant-handover-backup.json + attachments (online app restore)
//
// Who signs in (environment variables, set by tools/backup/Run-OnlineBackup.ps1):
//   HANDOVER_BACKUP_NAME      staff name exactly as on the sign-in list (an administrator)
//   HANDOVER_BACKUP_PASSWORD  that person's password
// Optional: HANDOVER_CONFIG_FILE (default js/config.js) - which database to back up.
// Exit code 0 = everything saved, 1 = something failed (details printed).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.resolve(process.argv[2] || path.join(root, "backup-out"));
const NAME = (process.env.HANDOVER_BACKUP_NAME || "").trim();
const PASSWORD = process.env.HANDOVER_BACKUP_PASSWORD || "";
const CONFIG = process.env.HANDOVER_CONFIG_FILE || path.join(root, "js", "config.js");

function fail(msg) { console.error("FAILED: " + msg); process.exit(1); }
if (!NAME || !PASSWORD) { fail("HANDOVER_BACKUP_NAME and HANDOVER_BACKUP_PASSWORD are not set."); }

/* ------------------------------------------------------------ a browser-like global */

const g = globalThis;
g.window = g; g.self = g;
const mem = new Map();
g.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k), clear: () => mem.clear(), key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
g.sessionStorage = g.localStorage;
const noopEl = () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, setAttribute() {},
  addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], remove() {}, innerHTML: "", textContent: "" });
g.document = { readyState: "complete", body: noopEl(), documentElement: noopEl(), getElementById: () => null,
  querySelector: () => null, querySelectorAll: () => [], createElement: noopEl, addEventListener() {} };
try { Object.defineProperty(g.navigator, "onLine", { value: true, configurable: true }); }
catch (e) { g.navigator = { onLine: true, userAgent: "node" }; }
g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
g.addEventListener = () => {}; g.removeEventListener = () => {};
g.location = new URL("https://handover-mobapp.local/");

function load(rel) {
  const file = path.isAbsolute(rel) ? rel : path.join(root, rel);
  vm.runInThisContext(fs.readFileSync(file, "utf8"), { filename: file });
}

/* ------------------------------------------------------------ folders (File System Access API on fs) */

class FileHandle {
  constructor(p) { this.kind = "file"; this.name = path.basename(p); this._p = p; }
  async getFile() { const b = fs.readFileSync(this._p); return new Blob([b]); }
  async createWritable() {
    const parts = [], p = this._p;
    return {
      async write(d) {
        if (typeof d === "string") { parts.push(Buffer.from(d, "utf8")); }
        else if (d && typeof d.arrayBuffer === "function") { parts.push(Buffer.from(await d.arrayBuffer())); }
        else if (d instanceof ArrayBuffer) { parts.push(Buffer.from(d)); }
        else if (ArrayBuffer.isView(d)) { parts.push(Buffer.from(d.buffer, d.byteOffset, d.byteLength)); }
        else { parts.push(Buffer.from(String(d))); }
      },
      async close() { fs.writeFileSync(p, Buffer.concat(parts)); }
    };
  }
}
class DirHandle {
  constructor(p) { this.kind = "directory"; this.name = path.basename(p); this._p = p; }
  async getDirectoryHandle(name, opts) {
    const p = path.join(this._p, name);
    if (!fs.existsSync(p)) { if (!(opts && opts.create)) { throw Object.assign(new Error("NotFound"), { name: "NotFoundError" }); } fs.mkdirSync(p, { recursive: true }); }
    return new DirHandle(p);
  }
  async getFileHandle(name, opts) {
    const p = path.join(this._p, name);
    if (!fs.existsSync(p) && !(opts && opts.create)) { throw Object.assign(new Error("NotFound"), { name: "NotFoundError" }); }
    return new FileHandle(p);
  }
  values() {
    const items = fs.readdirSync(this._p, { withFileTypes: true }).map((d) =>
      d.isDirectory() ? new DirHandle(path.join(this._p, d.name)) : new FileHandle(path.join(this._p, d.name)));
    let i = 0;
    return { next: async () => (i < items.length ? { done: false, value: items[i++] } : { done: true, value: undefined }) };
  }
}

/* ------------------------------------------------------------ run */

async function main() {
  load(CONFIG);
  const cfg = g.HANDOVER_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseKey) { fail("no database settings in " + CONFIG); }
  load("js/i18n.js");
  if (g.I18N && g.I18N.setLang) { g.I18N.setLang("en"); }
  load("js/core.js");
  load("js/vendor/supabase.js");
  load("js/store.js");
  load("js/move.js");
  const S = g.Store, M = g.MoveData;
  if (!S || !M || !M.exportHandoverData) { fail("could not load the app code"); }

  console.log("Database: " + cfg.supabaseUrl);
  const roster = await S.roster();
  const want = NAME.toLowerCase().replace(/\s+/g, " ");
  let who = roster.find((r) => String(r.name || "").toLowerCase().replace(/\s+/g, " ") === want);
  if (!who) {     // hidden service account (e.g. Backup Service): not on the sign-in list
    const r = await S.client.rpc("sign_in_hidden_id", { p_name: NAME });
    if (r && r.data) { who = { id: r.data, name: NAME }; }
  }
  if (!who) { fail('"' + NAME + '" is not on the sign-in list, and is not a hidden account that has set its password.'); }
  try { await S.signIn(who.id, PASSWORD); }
  catch (e) { fail("sign-in failed for " + who.name + " (" + (e.name === "WrongPassword" ? "wrong password - was it changed?" : e.message) + ")"); }
  await S.loadMaster();
  if (!S.isAdmin()) { fail(who.name + " is not an administrator."); }
  const me = S.me ? S.me() : { id: who.id, name: who.name };
  console.log("Signed in as " + who.name);

  fs.mkdirSync(outDir, { recursive: true });
  const parent = new DirHandle(outDir);
  const report = (state, label, detail) => {
    if (state === "run") { return; }
    console.log((state === "ok" ? "  ok    " : "  ERROR ") + label + (detail ? " - " + detail : ""));
  };

  console.log("1/2 Copy for the local app (HandoverData)");
  const a = await M.exportHandoverData(parent, me, report);
  console.log("2/2 Online backup (plant-handover-backup.json)");
  const b = await M.exportBackup(parent, me, report);

  try { await S.client.auth.signOut(); } catch (e) { /* ignore */ }
  const failed = (a.failed || 0) + (b.failed || 0);
  console.log("RESULT " + JSON.stringify({ local: a.folder, online: b.folder, failed }));
  process.exit(failed || !a.folder || !b.folder ? 1 : 0);
}

main().catch((e) => fail(e && e.stack || String(e)));
