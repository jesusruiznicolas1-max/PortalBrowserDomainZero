# Scramjet Proxy Browser

Tabbed proxy browser UI (matches the `New Tab` screenshot) powered by the
**latest Scramjet** (`@mercuryworkshop/scramjet`) with **Wisp** transport,
served by **Node.js + Express** via `@mercuryworkshop/proxy-bootstrap`.

## Quick start (Node 18+)

```bash
npm install
npm run dev
# open http://localhost:3030/
```

Service workers require a secure context: `http://localhost` works as-is.
For LAN / public hosting you must serve behind **HTTPS** (otherwise the
proxy will not initialise and the UI shows "Node backend required").

## Settings (gear button, top-right)

Stored per-browser in `localStorage` (`proxyBrowser.settings.v1`):

| Setting | Options | Notes |
|---|---|---|
| Transport | Libcurl (default) / Epoxy | Which Wisp transport the proxy uses. Switching reloads the page to reconnect. The frontend boots with your choice by reading the server-baked config from `/bootstrap-init.js` and constructing that transport (same flow as the stock client). |
| Theme | Slate Indigo (default) / Ocean Blue / Emerald Green / Crimson Rose | Recolors accents instantly, no reload needed. |
| Open new tab links inside the Browser | On (default) / Off | On: `target=_blank` links, middle-clicks, ctrl/cmd/shift-clicks and `window.open` popups open in the browser tabs. Off: links behave natively. |
| Page theme | Dark mode (default) / Light mode | Drives both the browser interface and what proxied sites see for `prefers-color-scheme`: JS matchMedia is spoofed (with live change events) and CSS `@media (prefers-color-scheme)` rules + media attributes are rewritten to match (originals restored on flip). Native controls follow via color-scheme. Independent of the UI accent Theme below. |
| Cache | Clear cache button | Deletes cached page content (CacheStorage). Settings and open tabs stay. |
| Data | Clear data button + type-`yes` confirm | Erases settings, cache, cookies, IndexedDB and service-worker registrations on this device, then reloads. Cannot be undone. |

## How it works

| Piece | File | Notes |
|---|---|---|
| Backend | `server.js` | Express + `bootstrap()` from `@mercuryworkshop/proxy-bootstrap`. Forwards the proxy's dynamic routes (`/bootstrap-init.js`, `/sw.js`, `/scram/*`, `/controller/*`, `/clients/*`) and the Wisp endpoint `/wisp/`. Serves `index.html` at `/`, root assets, and maps `/src/*` onto the project root for compat with the hosted copy. The libcurl client comes from the bootstrap; the epoxy client is served from the `@mercuryworkshop/epoxy-transport` dependency, so both Transport options work. |
| Frontend | `index.html` | The tabbed browser UI (mirror of the generator's `index.html`, kept identical). Calls `initBootstrap()` (provided by the backend), creates one Scramjet `Frame` per tab, navigates with `frame.go(url)`. |
| Favicon | `favicon.ico`, `apple-touch-icon.png`, `images/icon.jpg` | Globe icon. The HTML references `src/images/icon.jpg` (Perchance serves `src/`; locally `/src/*` is mapped to the project root) with an absolute-URL fallback; `favicon.ico` covers automatic browser requests. |
| Transport | Wisp | Same-origin `/wisp/`. Private-network destinations are blocked by default. |

To use this UI, take the `src/` folder as your project root
(`index.html` is already at the top level — it's the same file as the
generator's `index.html`), then run the server above.

## Versions

`package.json` pins exact `@mercuryworkshop/*` versions (scramjet 2.1.0,
controller 0.1.0, utils 0.1.0, epoxy 3.0.2, libcurl 2.0.6, bootstrap
0.0.5) — never `latest`. The 3.x alphas already exist on npm and the
dist file layout changes between majors (e.g. the 1.x bundle
`scramjet.all.js` became `scramjet_bundled.js` in 2.x), so floating
`latest` would silently change what `scripts/warm.js` downloads and what
the browser requests. Bump the pins deliberately and redeploy.

## Deploying to Vercel (fixed `500 FUNCTION_INVOCATION_FAILED`)

Deploy the **`src/` folder as the project root** (it contains
`package.json`, `server.js`, `index.html`, `vercel.json`).

What was wrong: the old `server.js` did `await bootstrap()` at import
time and then called `server.listen()` + `server.on("upgrade", ...)`.
On Vercel serverless functions that crashes the whole function —
`listen()` is illegal there and any top-level throw becomes the opaque
`500 FUNCTION_INVOCATION_FAILED` (e.g. `cle1::jvqxh-...`) with no real
message. There was also no `vercel.json`, so Vercel didn't know how to
route `/scramjet/*`, `/bootstrap-init.js`, etc.

What changed:

- `server.js` no longer boots at import time. It lazily `import()`s
  `@mercuryworkshop/proxy-bootstrap` per-request (cached), only for
  `/scram/*`, `/controller/*`, `/clients/*`, `/bootstrap-init.js`. Static routes
  (`/`, `/images`, favicons) serve without touching the proxy.
- `server.js` does `export default app` and only calls `listen()` when
  NOT on Vercel (`process.env.VERCEL` unset). Vercel uses the export;
  local/Render/Railway/Fly use `listen()` + WebSocket upgrade.
- Failures now return a JSON `500 { error, message }` (visible in the
  browser + Vercel function logs) instead of killing the function.
- `api/index.js` is the Vercel function entry (thin re-export of the app).
- `vercel.json` rewrites the dynamic paths to `/api/index` and bundles
  the static files the function needs via `includeFiles`. NOTE:
  `functions["api/index.js"].includeFiles` must stay a single
  brace-expansion string — Vercel's validator rejects arrays there
  (`should be string`, max 256 chars).
- `scripts/warm.js` mirrors whole `*/dist` directories into `vendor/`
  (`controller/`, `scram/`, `clients-libcurl/`, `clients-epoxy/`, plus
  stable `clients/*.js` entry names) and `server.js` serves any file under
  those URL prefixes — not a hand-picked file list — so sibling chunks,
  renames and future files keep working. Historical aliases are served
  too: `/scram/scramjet.all.js` → `scramjet_bundled.js` (the 1.x bundle
  name; stale tabs/caches running old code request it and would otherwise
  404-loop) and `/scramjet-utils.js` → `/scram/scramjet-utils.js`.
- `/health` and `/api/health` return `{ ok, serverless, wispUrl }`
  without booting the proxy — hit those first to check the function
  itself is alive. `/api/wisp-config` (and `/wisp-config`) returns
  `{ serverless, wispUrl, defaults }` for the UI boot probe.

Steps:

1. Push this folder, import into Vercel with **Root Directory = `src/`**
   (or wherever `package.json` + `vercel.json` live).
2. Vercel runs the build command automatically
   (`vercel.json` → `npm run vercel-build` → `scripts/warm.js`), which
   downloads the exact Scramjet/controller/utils/transport files into
   `vendor/` at BUILD time. Runtime on serverless is read-only, so
   proxy-bootstrap (which downloads to `dist/.downloads` on first
   request) could never boot there — the function instead serves the
   prebuilt `vendor/` files with the same URL shapes
   (`/bootstrap-init.js`, `/sw.js`, `/scram/*`, `/controller/*`,
   `/clients/*`). Do not commit `vendor/` (add it to `.gitignore` in
   your own repo); the build regenerates it every deploy.
3. Redeploy. Open `https://<your-app>.vercel.app/api/health` — you
   should see `{"ok":true,...}`. If that 500s, check Vercel Dashboard →
   Project → Deployments → Functions → Logs for the real stack trace.
4. Open `/` — the browser UI loads. The engine boots from the
   same-origin `vendor/` assets and connects Wisp externally (see
   below). Confirm with the status pill: `Scramjet ready - Libcurl via
   wisp.mercurywork.shop/wisp/`.

> **How Vercel works now:** Vercel serverless functions cannot hold the
> persistent WebSocket upgrade that **same-origin Wisp (`/wisp/`)**
> needs, so same-origin `/wisp*` intentionally returns `426`. The UI
> detects this (via `/api/health` → `serverless: true`, plus a
> `.vercel.app` hostname heuristic) and connects its Libcurl/Epoxy
> transport to an **external Wisp server** instead. Scramjet assets
> (`/sw.js`, `/scram/*`, `/controller/*`, `/clients/*`,
> `/bootstrap-init.js`) are plain GETs and work fine on Vercel.
>
> Wisp choice order: `?wisp=` query param → **Settings → Wisp server**
> → `WISP_URL` env var on Vercel → same-origin (skipped when
> serverless) → public fallbacks (`wss://wisp.mercurywork.shop/wisp/`,
> `wss://anura.pro/wisp/`). Auto mode WS-probes each candidate and
> uses the first reachable one; the status pill and error details show
> which endpoint is in use.
>
> For production, run your own long-lived Wisp host (Render, Railway,
> Fly.io: `npm install && npm start`) and set `WISP_URL` on Vercel to
> `wss://your-host/wisp/` — more reliable and private than the public
> fallbacks. Public servers can be slow, rate-limited, or block some
> sites.

## Troubleshooting

- **"Wisp connection failed" vs "Backend setup failed" (status pill on Vercel)** —
  these are two different problems:
  - `Backend setup failed` = the UI couldn't load `/bootstrap-init.js`.
    Fix the deploy first: Vercel project **Root Directory must be `src/`**
    (where `package.json` + `vercel.json` live), and the build logs must show
    `npm run vercel-build` populating `vendor/`. Then check
    `/api/health` → `{"ok":true,"serverless":true,...}` and
    `/bootstrap-init.js` → `async function initBootstrap`. If either fails,
    redeploy after fixing the Root Directory.
  - `Wisp connection failed` = assets loaded but no Wisp answered.
    Open **Settings → Test connection** (empty field = probe the full auto
    list). If both public fallbacks `FAIL`, your network is blocking them or
    they're down: paste your own `wss://…/wisp/` in **Settings → Wisp server**
    (or `?wisp=wss://…`, or `WISP_URL` env on Vercel) and reload. The reliable
    production fix is hosting your own Wisp: deploy this same `src/` to a
    long-lived host (Render / Railway / Fly.io: `npm install && npm start`),
    then set `WISP_URL=wss://your-host/wisp/` on the Vercel project.
- **"Node backend required"** — you opened the HTML file directly or on a
  host without the Node server. Run `node server.js` and use
  `http://localhost:3030/`.
- **"Vercel mode: connecting through external Wisp"** — normal on
  Vercel. Auto mode tries public Wisp servers; if they are down, paste
  your own `wss://…/wisp/` in Settings → Wisp server (or `?wisp=…`, or
  `WISP_URL` on Vercel) and reload. Both public fallbacks
  (`wss://wisp.mercurywork.shop/wisp/`, `wss://anura.pro/wisp/`) were
  verified with real proxied traffic through the pinned libcurl client.
- **Diagnosing a Wisp failure on Vercel** — the error screen's
  **Show error details** (plus the new **Copy details** button) now
  reports the boot **Stage** (`Contacting backend` → `Registering
  worker` → `Probing Wisp` → `Loading transport` → `Creating
  controller`) and every **Wisp probe** with its result, e.g.
  `OK 277ms wss://wisp.mercurywork.shop/wisp/ (websocket open)` or
  `FAIL 4000ms … (unreachable)`. Read it top-down:
  - Stage stuck at `Contacting backend` + `vendor` in the error →
    the Vercel build didn't run `scripts/warm.js` (`vendor/` missing).
    Confirm `npm run vercel-build` in the build logs, then redeploy.
  - `Boot failed: backend not detected (HTTP …)` / `could not reach
    /bootstrap-init.js` / `could not parse bootstrap config` → the
    deployment serves static files but not the server function (wrong
    Root Directory is the usual cause: Vercel must use `src/`, where
    `package.json` + `vercel.json` live). Fix the Root Directory,
    redeploy, then open `/api/health` (expect `{"ok":true,...}`) and
    `/bootstrap-init.js` (expect `async function initBootstrap`) directly.
  - `Boot failed: Failed to load script /scram/…` (or `/controller/…`,
    `/clients/…`, `/sw.js`) → `/bootstrap-init.js` loads but the build's
    `vendor/` is incomplete. Check the build logs for `scripts/warm.js`
    errors, confirm every `vendor/*.js` line printed, then redeploy.
  - Repeated `/scram/scramjet.all.js` 404s in the Vercel logs (with
    everything else 200) → a **stale tab/cache** is running old (1.x-era)
    client code: no current file references that name (verified against
    the published packages). The server now aliases it to the 2.x full
    bundle, but hard-reset anyway: close **all** tabs on the deployment
    (including preview URLs), unregister its service workers
    (DevTools → Application → Service Workers), clear site data for the
    origin, then load fresh. Preview deployments are immutable — an old
    preview tab keeps requesting old asset names forever.
  - All probes `FAIL` → your network (or country/firewall) is blocking
    those hosts, or they're down. Use **Settings → Test connection**
    to re-probe without reloading; paste your own server to fix it.
  - A probe `OK` but pages still fail with `Internal Service Worker
    Error` → the engine boots but traffic fails. The app offers
    **Try another Wisp server** on the error screen, and auto-switches
    (once per candidate, session-scoped) when the picked Wisp never
    answered a probe. If every Wisp behaves this way, the target site
    itself may be blocking proxy egress — try another site.
  - `Settings → Test connection` probes either your typed URL or, when
    the field is empty, the full auto-mode candidate list — no reload.
- **Blank page after navigation** — check the terminal for Wisp errors and
  the browser console for service-worker errors. HTTPS (or localhost) is required.
- **Deep links (`/?goto=https://example.com`)** — the tab waits for the
  Scramjet engine to connect (one shared boot, no race) and only shows the
  "backend isn't connected" error if boot genuinely fails. If you see that
  error, the backend really is unreachable; check the server terminal.
- **Private IP blocked** — intentional. The proxy refuses RFC1918 / loopback
  destinations to prevent SSRF against your LAN.
- **"Proxy worker starting... retrying..." refreshing forever** — the tab's
  navigation reached the server instead of the service worker, and kept
  missing. The usual cause is a restarted worker (idle kill or update):
  Scramjet's worker only routes `/~/…` after the page controller registers
  with it, that registration lives only in worker memory, and the worker's
  one-shot revive broadcast is easy to miss — so the worker routes nothing
  and every navigation falls through to the network placeholder. The UI now
  repairs that link automatically (re-registers the controller with the
  current worker on placeholder sighting, on retry, and on
  `controllerchange`), the placeholder gives up after ~8s by redirecting to
  a terminal page the UI detects on load, and miss-retries are bounded
  (3) before the error screen. If you still see it loop: hard-reload once
  (DevTools → Application → Service Workers → Unregister, then reload), and
  confirm `/sw.js` and `/controller/controller.sw.js` load without errors
  (a failed worker install now surfaces as a boot error instead of hanging).
- **"Cannot GET /~/sj/..."** — this was the first-visit race where the
  service worker wasn't controlling the page yet, so the frame's request
  reached Express instead of the worker. The client now waits for worker
  control before navigating (up to 8s, and SW registration + scripts boot
  in parallel with the Wisp probe so the worker gets a head start), the
  server answers those stray requests with a self-retrying placeholder
  (up to ~8s, then it redirects to a terminal "Cannot GET" page so the
  client actually notices and can retry), and the UI re-registers its
  controller with the worker and auto-retries frame.go() up to 3 times
  plus heals on late controllerchange — so you
  should no longer see "The page missed the proxy worker while it was
  starting" on first load. Any leftover case still routes to the error
  screen with a working retry button.
- **"The proxy worker isn't responding" / retrying doesn't help** — in-page
  retries (re-registering the controller with the worker, then `frame.go()`)
  exhausted without the worker routing again, which usually means stale
  worker state (an old service worker or corrupted stored controller
  prefixes from a previous deploy). Retries now escalate instead of
  repeating themselves: after the in-page attempts, the UI unregisters the
  site's service workers, drops the worker's stored prefixes, and reloads
  with `?goto=<target>` so the navigation replays on a fresh boot
  (budgeted to 2 automatic reloads per target; the error screen's
  **Try again** performs the same rebuild once more). This also covers
  Scramjet 0.2 alpha's dead-controller reply ("Proxy controller for this
  page is gone; reload the proxy page"), which the UI now recognizes as a
  missed worker instead of mistaking it for a loaded page. If it still
  fails after a rebuild: DevTools → Application → Service Workers →
  Unregister, clear site data for the origin, hard-reload — and check the
  error details' **Worker:** line plus the console for `/sw.js` /
  `/controller/controller.sw.js` load errors.
- **Browser "refused to connect" / "This site can't be reached" page inside
  the frame instead of the built-in error screen** — transport failures
  (site or Wisp unreachable) make Scramjet's worker answer with a network
  error, so the browser swaps in its own neterror page, whose document the
  UI cannot read (cross-origin). The UI now detects that unreadable
  document after a proxied navigation (with a short grace re-check) and
  replaces it with the normal "The site can't be reached" error screen,
  including the **Try another Wisp server** escape hatch when a Wisp
  endpoint is in use.
- **Enter in the address bar sometimes seems ignored, then navigates late**
  — two races: Scramjet 0.2 alpha's synchronous `Frame.go()` returns
  `undefined`, and calling `.catch()` on it threw, aborting the submit
  handler; and the URL-watcher plugin's stale events from the page being
  left overwrote `tab.url` and the address bar back to the old site until
  the new page committed. `go()` results are now normalized, stale watcher
  reports are ignored while a user navigation is in flight, watcher values
  are stored as strings, and the address bar is never overwritten while
  the user is editing it.
