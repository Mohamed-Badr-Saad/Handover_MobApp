/* ==========================================================================
   push.js - phone notifications (Web Push).
     Push.state()        -> what this phone can do right now
     Push.enable()       -> asks the phone's permission, then registers it
     Push.disable()      -> stops notifications on this phone
     Push.sync()         -> after sign-in: keeps the registration up to date
     Push.forget()       -> before sign-out: this phone stops getting them
     Push.maybePrompt()  -> the one-time "Get notified on this phone" card
     Push.card(el)       -> the Profile card (status, Turn on/off, Send a test)
   The messages themselves are sent by the server (database trigger -> Worker);
   sw.js shows them and opens the right page when tapped.
   ========================================================================== */
(function (global) {
  "use strict";

  var t = global.t;
  var esc = global.Util.esc;
  var ASK_AGAIN_MS = 3 * 864e5;      // "Not now" -> ask again after 3 days

  function S() { return global.Store; }

  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }
  function isStandalone() {
    return (global.matchMedia && global.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  }
  function apiSupported() {
    return "serviceWorker" in navigator && "PushManager" in global && "Notification" in global && global.isSecureContext;
  }

  /* "unsupported" | "ios-install" | "denied" | "off" | "on" */
  async function state() {
    if (isIos() && !isStandalone()) { return "ios-install"; }      // iPhone: only the installed app may notify
    if (!apiSupported()) { return "unsupported"; }
    if (Notification.permission === "denied") { return "denied"; }
    if (Notification.permission !== "granted") { return "off"; }
    var sub = await currentSub();
    return sub && global.Prefs.get("pushOn", false) ? "on" : "off";
  }

  async function registration() {
    var reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(function (_, no) { setTimeout(function () { no(new Error("no service worker")); }, 8000); })
    ]);
    return reg;
  }
  async function currentSub() {
    try { return await (await registration()).pushManager.getSubscription(); } catch (e) { return null; }
  }

  var keyCache = null;
  async function serverKey() {
    if (keyCache) { return keyCache; }
    var res = await fetch("api/push/key", { cache: "no-store" });
    if (!res.ok) { throw new Error("push not configured (" + res.status + ")"); }
    var data = await res.json();
    if (!data.key) { throw new Error("push not configured"); }
    keyCache = data.key;
    return keyCache;
  }
  function b64uToBytes(s) {
    s = String(s).replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) { s += "="; }
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
    return out;
  }
  function sameKey(sub, keyBytes) {
    var k = sub && sub.options && sub.options.applicationServerKey;
    if (!k) { return true; }            // browser does not say: assume it is ours
    var a = new Uint8Array(k);
    if (a.length !== keyBytes.length) { return false; }
    for (var i = 0; i < a.length; i++) { if (a[i] !== keyBytes[i]) { return false; } }
    return true;
  }

  /* Subscribe this browser (or reuse its subscription) and save it on the server. */
  async function register() {
    var key = b64uToBytes(await serverKey());
    var reg = await registration();
    var sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, key)) { try { await sub.unsubscribe(); } catch (e) { /* replaced below */ } sub = null; }
    if (!sub) { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); }
    var j = sub.toJSON();
    await S().pushSubscribe(j.endpoint, j.keys && j.keys.p256dh, j.keys && j.keys.auth, navigator.userAgent);
    global.Prefs.set("pushOn", true);
    global.Session.set("pushSynced", true);
    return sub;
  }

  /* Must be called from a tap (browsers only show the permission question then). */
  async function enable() {
    var st = await state();
    if (st === "ios-install" || st === "unsupported") { return st; }
    var perm = Notification.permission;
    if (perm === "default") { perm = await Notification.requestPermission(); }
    if (perm !== "granted") { global.Prefs.set("pushOn", false); return perm === "denied" ? "denied" : "off"; }
    await register();
    return "on";
  }

  async function disable() {
    global.Prefs.set("pushOn", false);
    var sub = await currentSub();
    if (!sub) { return "off"; }
    try { await S().pushUnsubscribe(sub.endpoint); } catch (e) { /* offline: server drops it later */ }
    try { await sub.unsubscribe(); } catch (e) { /* ignore */ }
    return "off";
  }

  /* After sign-in: if this phone already allowed notifications, make sure the
     server knows it belongs to the person now signed in. Silent, once a visit. */
  async function sync() {
    try {
      if (global.Session.get("pushSynced", false) || !global.Prefs.get("pushOn", false)) { return; }
      if ((await state()) === "unsupported" || Notification.permission !== "granted" || !navigator.onLine) { return; }
      await register();
    } catch (e) { /* try again next visit */ }
  }

  /* Before sign-out: the next person on this phone must turn them on for themselves. */
  async function forget() {
    global.Session.remove("pushSynced");
    try { await disable(); } catch (e) { /* ignore */ }
  }

  async function test() { return S().pushTest(); }

  /* ------------------------------------------------------------------ UI */

  var prompting = false;
  async function maybePrompt(opts) {
    opts = opts || {};
    if (prompting) { return; }
    var st = await state();
    if (st !== "off" || Notification.permission !== "default") { return; }
    if (!opts.force && Date.now() - Number(global.Prefs.get("pushAskedAt", 0)) < ASK_AGAIN_MS) { return; }
    var host = document.getElementById("modal-host");
    if (host && !host.classList.contains("hidden")) { return; }      // another card is open (install, ...)
    prompting = true;
    global.Prefs.set("pushAskedAt", Date.now());
    var body = document.createElement("div");
    body.innerHTML =
      '<div class="install-hero"><img src="img/icon-192.png" alt="" width="64" height="64">' +
        "<div><b>" + esc(t("push.askTitle")) + '</b><div class="small faint">' + esc(t("push.askText")) + "</div></div></div>" +
      '<p class="small faint" style="margin:0">' + esc(t("push.askNote")) + "</p>";
    var go = await global.UI.modal({ title: t("push.cardTitle"), body: body, buttons: [
      { label: t("push.notNow"), value: null },
      { label: t("push.turnOn"), primary: true, value: true }
    ] });
    prompting = false;
    if (go) { await turnOnWithFeedback(); }
  }

  async function turnOnWithFeedback() {
    try {
      var r = await enable();
      if (r === "on") { global.UI.toast(t("push.onToast"), "ok"); }
      else if (r === "denied") { global.UI.toast(t("push.deniedToast"), "err"); }
      return r;
    } catch (e) {
      global.UI.toast(t("push.failed"), "err");
      return "error";
    }
  }

  function deniedHelp() {
    if (isIos()) { return t("push.deniedIos"); }
    if (isStandalone()) { return t("push.deniedAndroidApp"); }
    return t("push.deniedBrowser");
  }

  /* Profile card */
  async function card(el) {
    if (!el) { return; }
    var st = await state();
    var html = "";
    if (st === "on") {
      html = '<p class="small" style="margin:0 0 10px"><b>' + esc(t("push.isOn")) + "</b> " + esc(t("push.isOnText")) + "</p>" +
        '<div class="btn-row"><button class="btn sm" data-push="test">' + esc(t("push.test")) + "</button>" +
        '<button class="btn sm ghost" data-push="off">' + esc(t("push.turnOff")) + "</button></div>";
    } else if (st === "off") {
      html = '<p class="small faint" style="margin:0 0 10px">' + esc(t("push.askText")) + "</p>" +
        '<button class="btn primary" data-push="on">' + esc(t("push.turnOn")) + "</button>";
    } else if (st === "denied") {
      html = '<p class="small" style="margin:0 0 6px"><b>' + esc(t("push.blocked")) + "</b></p>" +
        '<p class="small faint" style="margin:0 0 10px">' + esc(deniedHelp()) + "</p>" +
        '<button class="btn sm" data-push="recheck">' + esc(t("push.recheck")) + "</button>";
    } else if (st === "ios-install") {
      html = '<p class="small faint" style="margin:0">' + esc(t("push.iosInstall")) + "</p>";
    } else {
      html = '<p class="small faint" style="margin:0">' + esc(t("push.unsupported")) + "</p>";
    }
    el.innerHTML = html;
    var on = el.querySelector('[data-push="on"]');
    var off = el.querySelector('[data-push="off"]');
    var recheck = el.querySelector('[data-push="recheck"]');
    var tst = el.querySelector('[data-push="test"]');
    if (on) {
      on.addEventListener("click", async function () { on.disabled = true; await turnOnWithFeedback(); card(el); });
    }
    if (off) {
      off.addEventListener("click", async function () { off.disabled = true; await disable(); global.UI.toast(t("push.offToast")); card(el); });
    }
    if (recheck) {
      recheck.addEventListener("click", function () { card(el); });
    }
    if (tst) {
      tst.addEventListener("click", async function () {
        tst.disabled = true;
        try {
          await register();                       // make sure the server has this phone
          var n = await test();
          global.UI.toast(n ? t("push.testSent") : t("push.testNone"), n ? "ok" : "err");
        } catch (e) { global.UI.toast(t("push.failed"), "err"); }
        tst.disabled = false;
      });
    }
  }

  /* Small strip on the Notifications page while they are off. */
  async function strip(el) {
    if (!el) { return; }
    var st = await state();
    if (st !== "off" || Notification.permission === "denied") { el.innerHTML = ""; return; }
    el.innerHTML = '<div class="push-strip"><span>' + esc(t("push.stripText")) + "</span>" +
      '<button class="btn sm primary" data-push="on">' + esc(t("push.turnOn")) + "</button></div>";
    el.querySelector('[data-push="on"]').addEventListener("click", async function () {
      await turnOnWithFeedback(); strip(el);
    });
  }

  global.Push = {
    state: state, enable: enable, disable: disable, sync: sync, forget: forget, test: test,
    maybePrompt: maybePrompt, card: card, strip: strip
  };
})(window);
