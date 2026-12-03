// Makes the key pair for phone notifications. Run once:  node worker/vapid-keys.mjs
// Put both values in Cloudflare (Worker > Settings > Variables and Secrets) as SECRETS:
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY
// Keep the private key secret. Changing the keys later means every phone has to
// turn notifications on again.
const { webcrypto } = await import("node:crypto");
const subtle = (globalThis.crypto && globalThis.crypto.subtle) || webcrypto.subtle;
const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function makeVapidKeys() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: b64u(pub), privateKey: jwk.d };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("vapid-keys.mjs")) {
  const k = await makeVapidKeys();
  console.log("VAPID_PUBLIC_KEY=" + k.publicKey);
  console.log("VAPID_PRIVATE_KEY=" + k.privateKey);
}
