import http from "node:http";
import express from "express";

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// ---- config ----
const PORT = Number(process.env.PORT || 3030);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Public Wisp servers used as automatic fallbacks when the UI cannot reach
// a same-origin Wisp endpoint (e.g. Vercel serverless). Keep in sync with
// PUBLIC_WISP_FALLBACKS in index.html. Verified reachable 2026-12.
const PUBLIC_WISP_DEFAULTS = [
  "wss://wisp.mercurywork.shop/wisp/",
  "wss://anura.pro/wisp/",
];

// Optional: point the Vercel UI at your own long-lived Wisp host.
// Set `WISP_URL=wss://your-host/wisp/` in Vercel env vars (or pass
// `?wisp=wss://...` / Settings > Wisp server in the UI). The frontend
// prefers, in order: ?wisp= > Settings > WISP_URL > same-origin > public.
const CONFIGURED_WISP_URL =
  process.env.WISP_URL ||
  process.env.PUBLIC_WISP_URL ||
  process.env.WISP_SERVER ||
  null;

// Vercel (and most serverless platforms) set VERCEL / VERCEL_ENV.
// On serverless there is no long-lived process: no server.listen(),
// no "upgrade" event, so WebSockets (Wisp) cannot work there.
// We detect that case and run in "serverless mode": export the Express
// app, lazily boot the proxy, and fail same-origin Wisp with a clear
// JSON message instead of crashing the whole function (which is what
// produces `500 FUNCTION_INVOCATION_FAILED`). Live proxying on Vercel
// then works through an EXTERNAL Wisp server (WISP_URL env, ?wisp=,
// Settings, or the public fallbacks) — the browser connects its
// Libcurl/Epoxy transport straight to that server.
const IS_SERVERLESS =
  !!process.env.VERCEL ||
  !!process.env.VERCEL_ENV ||
  process.env.VERCEL === "1";

const app = express();
app.disable("x-powered-by");

// ---- health checks (never touch the proxy bootstrap, so they work
// even when the proxy itself is broken — useful to tell "function
// crashed" apart from "proxy failed to boot") ----
function healthPayload() {
  return {
    ok: true,
    serverless: IS_SERVERLESS,
    wispUrl: CONFIGURED_WISP_URL,
    time: new Date().toISOString(),
    node: process.version,
  };
}
app.get("/api/health", (req, res) => res.json(healthPayload()));
app.get("/health", (req, res) => res.json(healthPayload()));

// Frontend boot probe: tells the UI whether same-origin Wisp can work
// and which server-configured external Wisp to prefer.
function wispConfigPayload() {
  return {
    serverless: IS_SERVERLESS,
    wispUrl: CONFIGURED_WISP_URL,
    defaults: PUBLIC_WISP_DEFAULTS,
  };
}
app.get("/api/wisp-config", (req, res) => res.json(wispConfigPayload()));
app.get("/wisp-config", (req, res) => res.json(wispConfigPayload()));

// ---- serverless static vendor (Vercel) ----
// proxy-bootstrap downloads+extracts tarballs to dist/.downloads on
// first request — impossible at runtime on serverless (read-only
// filesystem except /tmp), so it can never boot there. Instead
// `npm run vercel-build` (vercel.json buildCommand) warms vendor/ at
// BUILD time (writable) and the function serves those prebuilt files
// with the same URL shapes + bootstrap-init.js format the browser
// expects. No runtime downloads, no writes.
const VENDOR_DIR = path.join(ROOT, "vendor");
// Mirrors @mercuryworkshop/proxy-bootstrap defaults (transport libcurl).
const VENDOR_BOOTSTRAP_CONFIG = {
  transport: "libcurl",
  swPath: "/sw.js",
  wispPath: "/wisp/",
  epoxyClientPath: "/clients/epoxy-client.js",
  libcurlClientPath: "/clients/libcurl-client.js",
  bareClientPath: "/clients/bare-client.js",
  bootstrapInitPath: "/bootstrap-init.js",
  scramjetControllerApiPath: "/controller/controller.api.js",
  scramjetControllerInjectPath: "/controller/controller.inject.js",
  scramjetControllerSwPath: "/controller/controller.sw.js",
  scramjetBundlePath: "/scram/scramjet.js",
  scramjetWasmPath: "/scram/scramjet.wasm",
  scramjetUtilsBundlePath: "/scram/scramjet-utils.js",
};
let vendorClientCache = null;
async function getVendorClient() {
  if (vendorClientCache !== null) return vendorClientCache;
  const { readFile } = await import("node:fs/promises");
  try {
    vendorClientCache = await readFile(
      path.join(VENDOR_DIR, "bootstrap-client.js"),
      "utf8",
    );
  } catch {
    vendorClientCache = null;
  }
  if (!vendorClientCache) {
    throw new Error(
      "vendor/bootstrap-client.js missing — run `npm run vercel-build` " +
        "(Vercel buildCommand) so scripts/warm.js populates vendor/.",
    );
  }
  return vendorClientCache;
}
function vendorMissing(res) {
  res.status(500).json({
    error: "vendor_missing",
    message:
      "Scramjet vendor files missing — run `npm run vercel-build` " +
      "(Vercel buildCommand runs it automatically) so scripts/warm.js " +
      "populates vendor/ at build time.",
  });
}
if (IS_SERVERLESS) {
  app.get("/bootstrap-init.js", async (req, res) => {
    let clientSrc;
    try {
      clientSrc = await getVendorClient();
    } catch (err) {
      return vendorMissing(res);
    }
    res.type("application/javascript").send(
      "async function initBootstrap() {\n" +
        "  const { init } = await import(\"data:text/javascript;base64," +
        Buffer.from(clientSrc).toString("base64") +
        "\");\n" +
        `  return init(${JSON.stringify(VENDOR_BOOTSTRAP_CONFIG)});\n` +
        "}",
    );
  });
  app.get("/sw.js", (req, res) => {
    res.type("application/javascript").send(
      `importScripts("${VENDOR_BOOTSTRAP_CONFIG.scramjetControllerSwPath}");\n` +
        "addEventListener(\"fetch\", (e) => {\n" +
        "  if ($scramjetController.shouldRoute(e)) {\n" +
        "    e.respondWith($scramjetController.route(e));\n" +
        "  }\n" +
        "});\n",
    );
  });
  // Serve the whole mirrored vendor tree (not just the entry files):
  // sibling chunks, source maps, renames and future files keep working.
  // Historical aliases: the 1.x client bundle `scramjet.all.js` (renamed
  // to `scramjet_bundled.js` in 2.x) and the old root `/scramjet-utils.js`
  // layout. Stale tabs/caches running old code request these and would
  // otherwise 404-loop here; the alias lets them boot instead.
  const VENDOR_ALIASES = {
    "/scram/scramjet.all.js": "scram/scramjet_bundled.js",
    "/scramjet-utils.js": "scram/scramjet-utils.js",
  };
  const VENDOR_DIRS = [
    ["/controller/", "controller/"],
    ["/scram/", "scram/"],
    ["/clients/", "clients/"],
    ["/clients-libcurl/", "clients-libcurl/"],
    ["/clients-epoxy/", "clients-epoxy/"],
  ];
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let rel = VENDOR_ALIASES[req.path];
    let aliased = !!rel;
    if (!rel) {
      for (const [prefix, dir] of VENDOR_DIRS) {
        if (req.path.startsWith(prefix) && req.path.length > prefix.length) {
          rel = dir + req.path.slice(prefix.length);
          break;
        }
      }
      if (!rel) return next();
    }
    if (aliased) {
      console.warn(`[proxy] serving historical alias ${req.path} (stale client?)`);
    }
    const file = path.normalize(path.join(VENDOR_DIR, rel));
    if (!file.startsWith(VENDOR_DIR + path.sep)) {
      return res
        .status(400)
        .json({ error: "bad_path", message: "Invalid asset path." });
    }
    {
      const opts = file.endsWith(".wasm")
        ? { headers: { "Content-Type": "application/wasm" } }
        : undefined;
      res.sendFile(file, opts, (err) => {
        if (err) {
          if (err.code === "ENOENT") return vendorMissing(res);
          res.status(err.status || 500).json({
            error: "vendor_error",
            message: err.message || String(err),
          });
        }
      });
    }
  });
}

// ---- lazy proxy bootstrap ----
// The old code did `await bootstrap()` at module top-level. On Vercel
// that means: any throw during import = the whole function crashes with
// FUNCTION_INVOCATION_FAILED and zero useful logs. Lazy + cached boot
// fixes that: static routes (/, images, favicon) serve without waiting
// for the proxy, and dynamic-route failures become a normal 500 JSON
// response with the real error message.
let bootstrapPromise = null;
function getBootstrap() {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      const mod = await import("@mercuryworkshop/proxy-bootstrap");
      return await mod.bootstrap();
    })().catch((err) => {
      // Allow a later request to retry instead of caching rejection forever.
      bootstrapPromise = null;
      throw err;
    });
  }
  return bootstrapPromise;
}
// Pre-warm on long-lived hosts only (local Node, Render, Railway, Fly...).
// On serverless every invocation is short-lived, so don't pay boot cost
// unless a dynamic route actually needs it.
if (!IS_SERVERLESS) {
  getBootstrap().catch((err) =>
    console.error("[proxy] bootstrap pre-warm failed:", err),
  );
}

// Epoxy client is served from our own node_modules: proxy-bootstrap only
// bundles the libcurl client, so without this the "Epoxy" transport option
// in the UI would 404 and silently fall back to libcurl.
let epoxyClientFile = null;
try {
  const epoxyMain = require.resolve("@mercuryworkshop/epoxy-transport");
  epoxyClientFile = path.join(path.dirname(epoxyMain), "index.js");
} catch {
  epoxyClientFile = null;
}

function isDynamicProxyPath(p) {
  // Must match what @mercuryworkshop/proxy-bootstrap actually serves:
  // /bootstrap-init.js, /sw.js, /scram/*, /controller/*, /clients/*.
  return (
    p === "/bootstrap-init.js" ||
    p === "/sw.js" ||
    p.startsWith("/scram/") ||
    p.startsWith("/controller/") ||
    p.startsWith("/clients/")
  );
}

// Let scramjet/wisp handle their own routes first — but ONLY for those
// paths, so static serving never waits on (or crashes from) bootstrap.
// Serverless never reaches here: vendor routes above already serve every
// known dynamic path, and proxy-bootstrap could never boot on a
// read-only filesystem anyway (it downloads to dist/.downloads).
if (!IS_SERVERLESS) {
  app.use(async (req, res, next) => {
    if (!isDynamicProxyPath(req.path)) return next();
    if (req.path === "/clients/epoxy-client.js" && epoxyClientFile) {
      return res.sendFile(epoxyClientFile, (err) => {
        if (err) {
          if (err.status === 404) return next();
          next(err);
        }
      });
    }
    try {
      const boot = await getBootstrap();
      if (boot.routeRequest(req, res)) return;
      next();
    } catch (err) {
      next(err);
    }
  });
}

// Proxied content (/~/sj/<controller>/<frame>/<encodedUrl>) is served by
// the service worker in the browser (Wisp runs client-side) — Express has
// no handler for it. When such a request reaches the server, the SW didn't
// intercept it: almost always the first-visit race where the worker is
// active but not yet controlling the page, so the iframe's navigation goes
// to the network and Express answers the raw "Cannot GET /~/sj/...".
// Return a tiny self-retrying page instead of that raw 404, so the frame
// heals itself once the worker takes control (usually well under a second,
// occasionally several seconds on a cold first visit while the worker
// installs). The placeholder reloads for at most ~8s. The client
// (checkServiceWorkerError) ignores it while it retries, actively
// re-registers its controller with the worker (the usual reason a
// navigation keeps missing is a restarted worker that lost that
// registration), auto-retries frame.go() a bounded number of times, and
// only shows an error screen if those retries give up too.
//
// Giving up must be a real navigation, not an in-place DOM mutation: the
// client only checks for the terminal state on iframe load, so the old
// mutate-in-place give-up fired no load event and the tab sat on the
// flashing placeholder forever (manual reload just restarted the cycle).
// On give-up the placeholder redirects to ?__swmiss=1, which this handler
// answers with a terminal "Cannot GET /~/..." document that the client
// detects on load.
app.use((req, res, next) => {
  if (!req.path.startsWith("/~/")) return next();
  function escHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  if (req.query && req.query.__swmiss) {
    return res
      .status(404)
      .set("Content-Type", "text/html; charset=utf-8")
      .send(
        "<!doctype html><html><head><meta charset=\"utf-8\">" +
          "<title>Cannot GET " + escHtml(req.path) + "</title></head>" +
          "<body><pre>Cannot GET " + escHtml(req.path) + "</pre></body></html>",
      );
  }
  res
    .status(503)
    .set("Content-Type", "text/html; charset=utf-8")
    .send(
      "<!doctype html><html><head><meta charset=\"utf-8\">" +
        "<title>Proxy worker starting...</title></head>" +
        '<body data-sw-retry="1"><p style="font:14px sans-serif;color:#888">Proxy worker starting&hellip; retrying&hellip;</p>' +
        "<script>(function(){try{var MAX=12;var k='swretry:'+location.pathname;var n=0;var storageOk=true;try{n=parseInt(sessionStorage.getItem(k)||'0',10)||0;}catch(x){storageOk=false;}if(!storageOk){n=parseInt((location.search.match(/[?&]__swn=(\\d+)/)||[])[1]||'0',10)||0;}if(n<MAX){if(storageOk){try{sessionStorage.setItem(k,String(n+1));}catch(x){}}var u=location.pathname+(storageOk?'':'?__swn='+(n+1));setTimeout(function(){location.replace(u);},700);}else{if(storageOk){try{sessionStorage.removeItem(k);}catch(x){}}location.replace(location.pathname+'?__swmiss=1');}}catch(e){setTimeout(function(){location.reload();},1000);}})();</script>" +
        "</body></html>",
    );
});

// The browser UI is index.html at the project root.
app.get("/", (req, res) => {
  res.sendFile(path.join(ROOT, "index.html"));
});

// Root-level assets (favicon, icons).
app.get("/favicon.ico", (req, res) => {
  res.sendFile(path.join(ROOT, "favicon.ico"));
});
app.get("/apple-touch-icon.png", (req, res) => {
  res.sendFile(path.join(ROOT, "apple-touch-icon.png"));
});
app.use("/images", express.static(path.join(ROOT, "images")));

// Compat: the hosted (Perchance) UI references project files as src/*,
// so map those onto the project root. This keeps index.html identical
// in both places and makes the in-UI server.js/package.json download
// buttons work locally too.
app.use("/src", express.static(ROOT, { index: false }));

// Wisp is a persistent WebSocket endpoint. Serverless functions have no
// upgrade event, so it can never connect there. Return a clear message
// instead of hanging or crashing. The UI detects this (via /api/health)
// and connects its transport to an external Wisp server instead.
if (IS_SERVERLESS) {
  app.use("/wisp", (req, res) => {
    res.status(426).json({
      error: "wisp_unsupported_on_serverless",
      message:
        "Same-origin Wisp is unavailable: Vercel serverless functions " +
        "cannot hold WebSocket upgrades. The UI connects to an external " +
        "Wisp server instead (auto public fallback, or set WISP_URL env / " +
        "Settings > Wisp server / ?wisp=wss://...). Scramjet assets work " +
        "on Vercel; only the Wisp endpoint needs to be external. " +
        "See README.md “Deploying to Vercel”.",
    });
  });
}

// JSON error handler: never let a proxy boot failure become an
// opaque FUNCTION_INVOCATION_FAILED. This returns the real message
// (visible in the browser + Vercel function logs).
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`[proxy] ${req.method} ${req.path} failed:`, err);
  if (res.headersSent) return next(err);
  res.status(500).json({
    error: "proxy_error",
    message: err && err.message ? err.message : String(err),
  });
});

// Vercel (@vercel/node) uses the default export as the function handler.
export default app;

// Long-lived hosts only: real HTTP server + WebSocket upgrade for Wisp.
// Vercel manages its own server — calling listen() there crashes the
// function (another classic FUNCTION_INVOCATION_FAILED cause).
if (!IS_SERVERLESS) {
  const server = http.createServer(app);
  server.on("upgrade", async (req, socket, head) => {
    try {
      const boot = await getBootstrap();
      boot.routeUpgrade(req, socket, head);
    } catch (err) {
      console.error("[proxy] upgrade failed:", err);
      try {
        socket.destroy();
      } catch {}
    }
  });

  server.listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}/`;
    console.log(`\n  scramjet proxy running`);
    console.log(`  -> ${url}`);
    console.log(`  Wisp endpoint: ws://localhost:${PORT}/wisp/`);
    console.log(`\n  NOTE: service workers require a secure context.`);
    console.log(`  Use http://localhost (allowed) or serve behind HTTPS.\n`);
  });
}
