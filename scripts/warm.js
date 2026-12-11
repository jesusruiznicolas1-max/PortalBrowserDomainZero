// Prebuild for serverless (Vercel): `npm run vercel-build`.
// proxy-bootstrap downloads+extracts tarballs to
// node_modules/.../dist/.downloads on first request — impossible at
// runtime on serverless (read-only filesystem except /tmp). So warm it
// at BUILD time (writable) and copy the exact files server.js serves
// into vendor/ at the project root, which vercel.json bundles via
// includeFiles. Runtime on serverless never touches proxy-bootstrap.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cp, mkdir, stat } from "node:fs/promises";

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VENDOR = path.join(ROOT, "vendor");

const { bootstrap } = await import("@mercuryworkshop/proxy-bootstrap");

// Warms controller + utils + scramjet + libcurl, then epoxy too
// (second call reuses the rest from disk).
await bootstrap({ transport: "libcurl" });
try {
  await bootstrap({ transport: "epoxy" });
} catch (e) {
  console.warn("[warm] epoxy warm failed (non-fatal):", e?.message || e);
}

// bootstrap() hardcodes dist/.downloads next to its own entry file.
const entry = require.resolve("@mercuryworkshop/proxy-bootstrap");
const DOWNLOADS = path.join(path.dirname(entry), ".downloads");

const FILES = [
  ["controller/package/dist/controller.api.js", "controller.api.js"],
  ["controller/package/dist/controller.inject.js", "controller.inject.js"],
  ["controller/package/dist/controller.sw.js", "controller.sw.js"],
  ["scramjet/package/dist/scramjet.js", "scramjet.js"],
  ["scramjet/package/dist/scramjet.wasm", "scramjet.wasm"],
  ["scramjet-utils/package/dist/scramjet-utils.js", "scramjet-utils.js"],
  ["libcurl-transport/package/dist/index.js", "libcurl-client.js"],
  ["epoxy-transport/package/dist/index.js", "epoxy-client.js"],
];

await mkdir(VENDOR, { recursive: true });
for (const [src, dest] of FILES) {
  await cp(path.join(DOWNLOADS, src), path.join(VENDOR, dest));
}
// bootstrap-client.js is bundled into bootstrap-init.js (base64 data URL).
await cp(
  path.join(path.dirname(entry), "bootstrap-client.js"),
  path.join(VENDOR, "bootstrap-client.js"),
);

for (const [, dest] of [...FILES, ["", "bootstrap-client.js"]]) {
  const s = await stat(path.join(VENDOR, dest));
  console.log(`vendor/${dest} ${(s.size / 1024).toFixed(1)} KiB`);
}
console.log("[warm] complete:", VENDOR);
