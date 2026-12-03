# Plant Handover – phone notifications & local testing

## A. Test on your PC without touching the online database

You need: **Node.js 18+**, **pnpm** (`npm i -g pnpm`), and **Docker Desktop** (running).

```powershell
cd G:\rashpetco\VScode\Handover_WebApp\mobile-pwa
pnpm db:start      # first time downloads the Supabase images (a few minutes)
pnpm dev           # app at http://localhost:5173
```

* `pnpm db:start` runs a private Supabase in Docker and applies every file in
  `supabase/migrations` plus `supabase/seed.sql` (staff list, tags, local settings).
* `pnpm dev` serves the app and **replaces `js/config.js` on the fly** with the local
  address and key. The real `js/config.js` is not changed, and the browser console shows
  an orange "LOCAL database" line, so you always know which database you are on.
* The first account you create locally becomes administrator (same as online).
* Local database screen (Studio): http://127.0.0.1:54323
* Start again from a clean database: `pnpm db:reset`. Stop it: `pnpm db:stop`.
* Phone notifications also work locally in Chrome on the PC (`localhost` counts as secure).
  Keys for that are created in `.dev.vars` automatically (never committed).

Test on your phone over Wi-Fi? Phones need HTTPS for install/notifications, so test those
two on the online app; everything else can be checked at `http://<PC-IP>:5173`.

## B. Put the update online (in this order)

1. **Database** – Supabase dashboard → *SQL Editor* → run, in order:
   * `supabase/migrations/20261203000007_equipment_fields.sql`
   * `supabase/migrations/20261203000008_push.sql`
     (if it says *pg_net* is missing: *Database → Extensions → pg_net → Enable*, then run it again)
2. **Keys** – on your PC: `pnpm vapid` (or `node worker/vapid-keys.mjs`). It prints
   `VAPID_PUBLIC_KEY=...` and `VAPID_PRIVATE_KEY=...`.
3. **Push secret** – in the SQL Editor:
   `select value from private.settings where key = 'push_secret';`
4. **Cloudflare** – Workers & Pages → *handover-mobapp* → Settings → Variables and Secrets →
   add three **Secrets**: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `PUSH_SECRET`.
5. **Code** – commit and push to GitHub; Cloudflare deploys it.
6. Check: open `https://handover-mobapp.badrm7103.workers.dev/api/push/key` – it must show
   `{"key":"..."}`. Then in the app: Profile → *Notifications on this phone* → Turn on →
   *Send a test*.

Do step 1 **before** step 5: the new app saves equipment fields the old database does not have.

## C. How notifications work

* After sign-in the app invites each person once ("Get notified on this phone"); "Not now"
  asks again after 3 days. Profile always has Turn on / Turn off / Send a test.
* iPhone: only the **installed** app (Add to Home Screen) can notify – the app says so.
* Who gets what: every new handover, comment, action added/completed, attachment and status
  change. Managers' database items go to managers only. Nobody is notified about their own work.
* Signing out turns notifications off on that phone, so the next person must turn them on.
* Blocked by mistake? Android: long-press the app icon → App info → Notifications → Allow
  (in Chrome: the icon left of the address → Permissions → Notifications). iPhone: Settings →
  Notifications → Plant Handover.
* Logs: Cloudflare → handover-mobapp → Logs shows `push: N sent, N gone, N failed`.
