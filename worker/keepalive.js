/* Plant Handover - Cloudflare Worker
   - Serves the app files (every other request comes from the assets).
   - GET  /api/push/key : the public VAPID key the app needs to turn on notifications.
   - POST /api/push     : called by the database (pg_net) when a notification is saved;
                          sends it to the phones listed in the request.
   - Once a day (cron in wrangler.jsonc) calls the database's keepalive() function,
     so the free Supabase project never pauses after 7 days without use.

   Settings (Cloudflare > Worker > Settings > Variables and Secrets):
     SUPABASE_URL, SUPABASE_KEY  - public, in wrangler.jsonc
     VAPID_SUBJECT               - public, in wrangler.jsonc
     VAPID_PUBLIC_KEY            - secret  (from: node worker/vapid-keys.mjs)
     VAPID_PRIVATE_KEY           - secret  (from: node worker/vapid-keys.mjs)
     PUSH_SECRET                 - secret  (from the database: private.settings 'push_secret') */
import { sendAll } from "./push.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/push/key") { return pushKey(env); }
    if (url.pathname === "/api/push") { return pushHandler(request, env, ctx); }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(wakeUp(env));
  }
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function pushKey(env) {
  const key = String(env.VAPID_PUBLIC_KEY || "").trim();
  return key ? json({ key }) : json({ error: "not configured" }, 503);
}

function sameSecret(a, b) {
  a = String(a || ""); b = String(b || "");
  if (!a || !b || a.length !== b.length) { return false; }
  let diff = 0;
  for (let i = 0; i < a.length; i++) { diff |= a.charCodeAt(i) ^ b.charCodeAt(i); }
  return diff === 0;
}

export async function pushHandler(request, env, ctx) {
  if (request.method !== "POST") { return json({ error: "method" }, 405); }
  if (!env.PUSH_SECRET || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) { return json({ error: "not configured" }, 503); }
  if (!sameSecret(request.headers.get("x-push-secret"), env.PUSH_SECRET)) { return json({ error: "forbidden" }, 403); }
  let data;
  try { data = await request.json(); } catch (e) { return json({ error: "bad json" }, 400); }
  const subs = Array.isArray(data && data.subscriptions) ? data.subscriptions.filter((s) =>
    s && typeof s.endpoint === "string" && /^https:\/\//.test(s.endpoint) && s.p256dh && s.auth) : [];
  const m = (data && data.message) || {};
  const message = {
    title: String(m.title || "Plant Handover").slice(0, 120),
    body: String(m.body || "").slice(0, 240),
    url: /^#\/[\w\/-]*$/.test(String(m.url || "")) ? m.url : "#/notifications",
    tag: String(m.tag || "plant-handover").slice(0, 64),
    id: String(m.id || "")
  };
  if (!subs.length) { return json({ sent: 0 }); }
  const job = deliver(subs, message, env);
  if (ctx && ctx.waitUntil) { ctx.waitUntil(job); return json({ queued: subs.length }, 202); }
  return json(await job);
}

async function deliver(subs, message, env) {
  const results = await sendAll(subs, message, env);
  const gone = results.filter((r) => r.gone).map((r) => r.endpoint);
  const failed = results.filter((r) => !r.gone && !(r.status >= 200 && r.status < 300));
  console.log("push: " + results.length + " sent, " + gone.length + " gone, " + failed.length + " failed" +
    (failed.length ? " (" + failed.map((r) => r.status + (r.error ? " " + r.error : "")).join(", ") + ")" : ""));
  if (gone.length && env.SUPABASE_URL && env.SUPABASE_KEY) {
    try {
      await fetch(env.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/rpc/push_gone", {
        method: "POST",
        headers: { apikey: env.SUPABASE_KEY, Authorization: "Bearer " + env.SUPABASE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ p_secret: env.PUSH_SECRET, p_endpoints: gone })
      });
    } catch (e) { console.log("push_gone failed: " + (e && e.message)); }
  }
  return { sent: results.length, gone: gone.length, failed: failed.length };
}

export async function wakeUp(env) {
  const url = env.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/rpc/keepalive";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { apikey: env.SUPABASE_KEY, Authorization: "Bearer " + env.SUPABASE_KEY, "Content-Type": "application/json" },
        body: "{}"
      });
      const text = await res.text();
      console.log("keepalive attempt " + attempt + ": " + res.status + " " + text);
      if (res.ok) { return { ok: true, status: res.status, body: text }; }
    } catch (e) {
      console.log("keepalive attempt " + attempt + " failed: " + (e && e.message));
    }
    await new Promise((r) => setTimeout(r, attempt * 5000));
  }
  return { ok: false };
}
