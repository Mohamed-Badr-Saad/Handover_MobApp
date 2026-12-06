// Plant Handover - OneDrive / SharePoint uploader for the monthly backup (Microsoft Graph).
// No packages needed (Node 18+). Used by .github/workflows/*.yml.
//
//   node tools/onedrive.mjs connect              one-time: sign in with a code, prints where to go
//   node tools/onedrive.mjs upload <file>...     upload zips into the backup folder (old ones are kept unless KEEP is set)
//
// Settings (GitHub secrets -> environment):
//   MS_CLIENT_ID      Application (client) ID of the "Plant Handover Backup" app registration
//   MS_TENANT_ID      Directory (tenant) ID (or "organizations")
//   MS_REFRESH_TOKEN  saved by the "connect" workflow (upload only)
//   ONEDRIVE_FOLDER   the sharing link of the backup folder (upload only)
//   KEEP              backups of each kind to keep (default 0 = keep them all)
//   TOKEN_OUT         file to write the new refresh token to (Microsoft hands out a new one each time)
import fs from "node:fs";
import path from "node:path";

const LOGIN = (process.env.MS_LOGIN_BASE || "https://login.microsoftonline.com").replace(/\/+$/, "");
const GRAPH = (process.env.MS_GRAPH_BASE || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
const CLIENT = process.env.MS_CLIENT_ID || "";
const TENANT = process.env.MS_TENANT_ID || "organizations";
const SCOPE = "offline_access Files.ReadWrite User.Read";
const CHUNK = Number(process.env.UPLOAD_CHUNK || 60 * 327680);      // ~19.7 MB, a multiple of 320 KiB as Graph requires
const KEEP = Math.max(0, Number(process.env.KEEP || 0));       // 0 = keep every backup

function die(msg) { console.error("FAILED: " + msg); process.exit(1); }
function form(obj) { return new URLSearchParams(obj).toString(); }
async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
function saveToken(rt) {
  if (process.env.TOKEN_OUT && rt) { fs.writeFileSync(process.env.TOKEN_OUT, rt, { mode: 0o600 }); }
}

/* ---------------------------------------------------------------- one-time sign-in (device code) */

async function connect() {
  if (!CLIENT) { die("MS_CLIENT_ID is not set."); }
  const start = await post(`${LOGIN}/${TENANT}/oauth2/v2.0/devicecode`, { client_id: CLIENT, scope: SCOPE });
  if (!start.ok) { die("could not start sign-in: " + (start.data.error_description || start.status)); }
  const d = start.data;
  console.log("\n==================================================================");
  console.log("  Open  " + d.verification_uri + "  and enter the code:  " + d.user_code);
  console.log("  Sign in with the Microsoft account that owns the backup folder.");
  console.log("==================================================================\n");
  const until = Date.now() + (Number(d.expires_in) || 900) * 1000;
  let wait = (Number(d.interval) || 5) * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, wait));
    const t = await post(`${LOGIN}/${TENANT}/oauth2/v2.0/token`, {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: CLIENT, device_code: d.device_code
    });
    if (t.ok && t.data.refresh_token) {
      saveToken(t.data.refresh_token);
      const me = await graph("GET", "/me?$select=displayName,userPrincipalName", null, t.data.access_token).catch(() => null);
      console.log("Connected" + (me ? " as " + me.displayName + " (" + me.userPrincipalName + ")" : "") + ".");
      return;
    }
    const err = t.data.error;
    if (err === "authorization_pending") { continue; }
    if (err === "slow_down") { wait += 5000; continue; }
    die("sign-in failed: " + (t.data.error_description || err || t.status));
  }
  die("the code expired before sign-in finished - run it again.");
}

/* ---------------------------------------------------------------- Graph */

async function accessToken() {
  const rt = (process.env.MS_REFRESH_TOKEN || "").trim();
  if (!CLIENT || !rt) { die("MS_CLIENT_ID / MS_REFRESH_TOKEN are not set - run the 'Connect OneDrive' workflow first."); }
  const t = await post(`${LOGIN}/${TENANT}/oauth2/v2.0/token`, { grant_type: "refresh_token", client_id: CLIENT, refresh_token: rt, scope: SCOPE });
  if (!t.ok) {
    die("Microsoft sign-in expired or was revoked (" + (t.data.error_description || t.data.error || t.status) +
        ") - run the 'Connect OneDrive' workflow again.");
  }
  saveToken(t.data.refresh_token);
  return t.data.access_token;
}

async function graph(method, url, body, token, extraHeaders) {
  const res = await fetch(url.startsWith("http") ? url : GRAPH + url, {
    method,
    headers: Object.assign({ Authorization: "Bearer " + token }, body && !(body instanceof Uint8Array) ? { "Content-Type": "application/json" } : {}, extraHeaders || {}),
    body: body == null ? undefined : (body instanceof Uint8Array ? body : JSON.stringify(body))
  });
  if (res.status === 204) { return null; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { throw new Error(method + " " + url.split("?")[0] + " -> " + res.status + " " + ((data.error && data.error.message) || "")); }
  return data;
}

function shareId(link) {
  return "u!" + Buffer.from(link, "utf8").toString("base64").replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
}

async function uploadFile(token, driveId, folderId, file) {
  const name = path.basename(file);
  const size = fs.statSync(file).size;
  const session = await graph("POST", `/drives/${driveId}/items/${folderId}:/${encodeURIComponent(name)}:/createUploadSession`,
    { item: { "@microsoft.graph.conflictBehavior": "replace", name } }, token);
  const fd = fs.openSync(file, "r");
  try {
    let pos = 0, done = null;
    while (pos < size) {
      const len = Math.min(CHUNK, size - pos);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      let tries = 0, res;
      for (;;) {
        // the upload URL is pre-authorised: no Authorization header here
        res = await fetch(session.uploadUrl, { method: "PUT", headers: { "Content-Length": String(len), "Content-Range": `bytes ${pos}-${pos + len - 1}/${size}` }, body: buf });
        if (res.ok || ++tries >= 4 || (res.status < 500 && res.status !== 429)) { break; }
        await new Promise((r) => setTimeout(r, tries * 3000));
      }
      if (!res.ok) { throw new Error("upload of " + name + " failed at byte " + pos + " (" + res.status + ")"); }
      if (res.status === 200 || res.status === 201) { done = await res.json().catch(() => ({})); }
      pos += len;
    }
    console.log("  uploaded " + name + " (" + (size / 1048576).toFixed(1) + " MB)");
    return done;
  } finally { fs.closeSync(fd); }
}

async function upload(files) {
  if (!files.length) { die("no files to upload."); }
  const link = (process.env.ONEDRIVE_FOLDER || "").trim();
  if (!link) { die("ONEDRIVE_FOLDER (the folder's sharing link) is not set."); }
  const token = await accessToken();
  const folder = await graph("GET", `/shares/${shareId(link)}/driveItem?$select=id,name,folder,parentReference`, null, token);
  if (!folder.folder) { die("the ONEDRIVE_FOLDER link does not point to a folder."); }
  const driveId = folder.parentReference.driveId, folderId = folder.id;
  console.log("Backup folder: " + folder.name);
  for (const f of files) { await uploadFile(token, driveId, folderId, f); }

  if (!KEEP) { console.log("Done (all earlier backups kept)."); return; }
  // keep the newest KEEP of each kind (file names carry the date, so name order = date order)
  const kinds = [...new Set(files.map((f) => path.basename(f).replace(/\d{4}-\d{2}-\d{2}_\d{4}\.zip$/i, "")))];
  const list = (await graph("GET", `/drives/${driveId}/items/${folderId}/children?$select=id,name&$top=999`, null, token)).value || [];
  for (const kind of kinds) {
    const mine = list.filter((x) => x.name.startsWith(kind) && /\.zip$/i.test(x.name)).sort((a, b) => b.name.localeCompare(a.name));
    for (const old of mine.slice(KEEP)) {
      await graph("DELETE", `/drives/${driveId}/items/${old.id}`, null, token);
      console.log("  removed old backup " + old.name);
    }
  }
  console.log("Done.");
}

const [cmd, ...rest] = process.argv.slice(2);
(cmd === "connect" ? connect() : cmd === "upload" ? upload(rest) : Promise.resolve(die("use: connect | upload <files>")))
  .catch((e) => die(e && e.message || String(e)));
