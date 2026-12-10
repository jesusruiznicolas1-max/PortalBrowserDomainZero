import http from "node:http";
import express from "express";

import path from "node:path";
import { fileURLToPath } from "node:url";

// ---- config ----
const PORT = Number(process.env.PORT || 3030);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Vercel (and most serverless platforms) set VERCEL / VERCEL_ENV.
// On serverless there is no long-lived process: no server.listen(),
// no "upgrade" event, so WebSockets (Wisp) cannot work there.
// We detect that case and run in "serverless mode": export the Express
// app, lazily boot the proxy, and fail Wisp with a clear JSON message
// instead of crashing the whole function (which is what produces
// `500 FUNCTION_INVOCATION_FAILED`).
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
    time: new Date().toISOString(),
    node: process.version,
  };
}
app.get("/api/health", (req, res) => res.json(healthPayload()));
app.get("/health", (req, res) => res.json(healthPayload()));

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

function isDynamicProxyPath(p) {
  return (
    p === "/bootstrap-init.js" ||
    p.startsWith("/scramjet/") ||
    p.startsWith("/controller/")
  );
}

// Let scramjet/wisp handle their own routes first — but ONLY for those
// paths, so static serving never waits on (or crashes from) bootstrap.
app.use(async (req, res, next) => {
  if (!isDynamicProxyPath(req.path)) return next();
  try {
    const boot = await getBootstrap();
    if (boot.routeRequest(req, res)) return;
    next();
  } catch (err) {
    next(err);
  }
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
// instead of hanging or crashing.
if (IS_SERVERLESS) {
  app.use("/wisp", (req, res) => {
    res.status(426).json({
      error: "wisp_unsupported_on_serverless",
      message:
        "Wisp is a persistent WebSocket endpoint and Vercel serverless " +
        "functions cannot hold WebSocket upgrades. The UI and /scramjet/* " +
        "assets work on Vercel, but live proxying needs a long-lived Node " +
        "host (Render, Railway, Fly.io, or `node server.js` locally). " +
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
