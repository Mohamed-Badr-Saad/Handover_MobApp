/* Plant Handover - Web Push sender (no libraries: Web Crypto only).
   Works in Cloudflare Workers and in Node 18+ (used by the local dev server).

   - VAPID (RFC 8292): a short ES256 token proves the message comes from us.
   - Message encryption (RFC 8291, "aes128gcm"): only the phone can read it.

   Keys (base64url, made once with `node worker/vapid-keys.mjs`):
     VAPID_PUBLIC_KEY  - 65-byte P-256 public key (also given to the app)
     VAPID_PRIVATE_KEY - 32-byte private key (secret)                           */

const enc = new TextEncoder();

export function b64uToBytes(s) {
  s = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) { s += "="; }
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
  return out;
}
export function bytesToB64u(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < b.length; i++) { bin += String.fromCharCode(b[i]); }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function concat(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/* ------------------------------------------------------------------ VAPID */

const tokenCache = new Map();   // audience -> { token, exp }

async function vapidKey(publicB64u, privateB64u) {
  const pub = b64uToBytes(publicB64u);
  if (pub.length !== 65 || pub[0] !== 4) { throw new Error("VAPID_PUBLIC_KEY is not a P-256 public key"); }
  const jwk = {
    kty: "EC", crv: "P-256", ext: true,
    x: bytesToB64u(pub.slice(1, 33)), y: bytesToB64u(pub.slice(33, 65)),
    d: String(privateB64u || "").trim()
  };
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

export async function vapidHeader(endpoint, env) {
  const aud = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  const hit = tokenCache.get(aud);
  if (!hit || hit.exp - now < 600) {
    const exp = now + 12 * 3600;
    const head = bytesToB64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
    const body = bytesToB64u(enc.encode(JSON.stringify({ aud, exp, sub: env.VAPID_SUBJECT || "mailto:admin@example.com" })));
    const key = await vapidKey(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head + "." + body)));
    tokenCache.set(aud, { token: head + "." + body + "." + bytesToB64u(sig), exp });
  }
  return "vapid t=" + tokenCache.get(aud).token + ", k=" + String(env.VAPID_PUBLIC_KEY).trim();
}

/* ------------------------------------------------------------- encryption */

export async function encryptPayload(subscription, plaintext, opts) {
  opts = opts || {};
  const uaPublic = b64uToBytes(subscription.p256dh);
  const authSecret = b64uToBytes(subscription.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) { throw new Error("bad subscription keys"); }

  const local = opts.localKeys || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));

  // RFC 8291 section 3.4
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const data = typeof plaintext === "string" ? enc.encode(plaintext) : plaintext;
  const padded = concat(data, new Uint8Array([2]));       // 0x02 = last (only) record, no padding
  const key = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, padded));

  const rs = new Uint8Array([0, 0, 16, 0]);               // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/* ------------------------------------------------------------------ send */

export async function sendPush(subscription, message, env, fetchImpl) {
  const body = await encryptPayload(subscription, JSON.stringify(message));
  const res = await (fetchImpl || fetch)(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(subscription.endpoint, env),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "normal",
      Topic: String(message.tag || "plant-handover").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "plant-handover"
    },
    body
  });
  return { endpoint: subscription.endpoint, status: res.status, gone: res.status === 404 || res.status === 410 };
}

export async function sendAll(subscriptions, message, env, fetchImpl) {
  const results = [];
  const queue = subscriptions.slice();
  async function worker() {
    while (queue.length) {
      const s = queue.shift();
      try { results.push(await sendPush(s, message, env, fetchImpl)); }
      catch (e) { results.push({ endpoint: s.endpoint, status: 0, error: String(e && e.message || e) }); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, worker));
  return results;
}
