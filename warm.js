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
import { cp, mkdir, readdir, stat } from "node:fs/promises";

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VENDOR = path.join(ROOT, "vendor");

const { bootstrap } = await import("@mercuryworkshop/proxy-bootstrap");

// Warms controller + utils + scramjet + libcurl, then epoxy too
// (second call reuses the rest from disk).
await bootstrap({ transport: "libcurl" });
let epoxyWarmed = true;
try {
  await bootstrap({ transport: "epoxy" });
} catch (e) {
  epoxyWarmed = false;
  console.warn("[warm] epoxy warm failed (non-fatal):", e?.message || e);
}

// bootstrap() hardcodes dist/.downloads next to its own entry file.
const entry = require.resolve("@mercuryworkshop/proxy-bootstrap");
const DOWNLOADS = path.join(path.dirname(entry), ".downloads");

// Mirror whole dist directories, not a hand-picked file list: sibling
// chunks, source maps, renames (e.g. the historical 1.x bundle name
// `scramjet.all.js`, now `scramjet_bundled.js`) and future files keep
// working without code edits. The server maps URL prefixes onto these
// directories (see server.js).
const DIRS = [
  ["controller/package/dist", "controller"],
  ["scramjet/package/dist", "scram"],
  ["scramjet-utils/package/dist", "scram"],
  ["libcurl-transport/package/dist", "clients-libcurl"],
];
if (epoxyWarmed) DIRS.push(["epoxy-transport/package/dist", "clients-epoxy"]);
else console.warn("[warm] skipping epoxy vendor copy (warm failed)");

await mkdir(VENDOR, { recursive: true });
for (const [src, dest] of DIRS) {
  await mkdir(path.join(VENDOR, dest), { recursive: true });
  await cp(path.join(DOWNLOADS, src), path.join(VENDOR, dest), {
    recursive: true,
  });
}
// Stable entry names the browser config expects:
await mkdir(path.join(VENDOR, "clients"), { recursive: true });
await cp(
  path.join(VENDOR, "clients-libcurl", "index.js"),
  path.join(VENDOR, "clients", "libcurl-client.js"),
);
if (epoxyWarmed) {
  await cp(
    path.join(VENDOR, "clients-epoxy", "index.js"),
    path.join(VENDOR, "clients", "epoxy-client.js"),
  );
} else {
  console.warn(
    "[warm] vendor/clients/epoxy-client.js missing — the UI falls back to Libcurl automatically",
  );
}
// bootstrap-client.js is bundled into bootstrap-init.js (base64 data URL).
await cp(
  path.join(path.dirname(entry), "bootstrap-client.js"),
  path.join(VENDOR, "bootstrap-client.js"),
);

// Log the whole tree so the build logs show exactly what will be served.
async function walkVendor(dir, base, out) {
  for (const name of await readdir(dir)) {
    const full = path.join(dir, name);
    const s = await stat(full);
    if (s.isDirectory()) await walkVendor(full, base + name + "/", out);
    else out.push([base + name, s.size]);
  }
  return out;
}
for (const [rel, size] of await walkVendor(VENDOR, "vendor/", [])) {
  console.log(`${rel} ${(size / 1024).toFixed(1)} KiB`);
}
console.log("[warm] complete:", VENDOR);
