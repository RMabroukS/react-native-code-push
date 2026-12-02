#!/usr/bin/env node
/*
 * Source maps for CodePush crash symbolication (CodePush Console SDK protocol v1).
 *
 *   codepush-sourcemap compose --packager <bundle.map> --hermes <bundle.hbc.map> --out <composed.map>
 *       Composes the Metro (packager) map with the Hermes bytecode map, using
 *       react-native/scripts/compose-source-maps.js of the app. Hermes stack traces carry bytecode
 *       offsets ("address at index.android.bundle:1:<offset>"); only the composed map resolves them.
 *
 *   codepush-sourcemap upload --app <name> --deployment <name> --label <vN> --sourcemap <file>
 *                             [--server <url>] [--access-key <key>]
 *       PUT {server}/apps/:app/deployments/:deployment/releases/:label/sourcemap (raw JSON body).
 *       Server and key default to CODEPUSH_SERVER_URL / CODEPUSH_ACCESS_KEY.
 *
 * Upload the map of exactly the bundle you released (same build), right after the release:
 * errors are grouped with the frames symbolicated at ingest time.
 */
"use strict";

const fs = require("fs");
const { spawnSync } = require("child_process");

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) args[key] = true;
      else {
        args[key] = next;
        i++;
      }
    } else args._.push(a);
  }
  return args;
}

function fail(message) {
  const error = new Error(message);
  error.userFacing = true;
  throw error;
}

/** Finds react-native/scripts/compose-source-maps.js from the app's folder. */
function findComposeScript(fromDir) {
  // react-native's "exports" may hide the subpath from require.resolve: walk up node_modules too.
  try {
    return require.resolve("react-native/scripts/compose-source-maps.js", { paths: [fromDir] });
  } catch {
    // fall through
  }
  let dir = require("path").resolve(fromDir);
  for (;;) {
    const candidate = require("path").join(dir, "node_modules", "react-native", "scripts", "compose-source-maps.js");
    if (fs.existsSync(candidate)) return candidate;
    const parent = require("path").dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function compose({ packager, hermes, out, cwd = process.cwd() }) {
  if (!packager || !hermes || !out) fail("compose needs --packager <bundle.map> --hermes <bundle.hbc.map> --out <file>");
  for (const f of [packager, hermes]) if (!fs.existsSync(f)) fail(`Not found: ${f}`);
  const script = findComposeScript(cwd);
  if (!script) fail("react-native/scripts/compose-source-maps.js not found (run this from your app folder).");
  const r = spawnSync(process.execPath, [script, packager, hermes, "-o", out], { stdio: "inherit", cwd });
  if (r.status !== 0) fail(`compose-source-maps failed (exit ${r.status})`);
  return out;
}

/** Light check of what the server accepts: version 3 with mappings, not an index map. */
function validateSourceMap(text) {
  let map;
  try {
    map = JSON.parse(text);
  } catch {
    fail("The file is not JSON.");
  }
  if (!map || map.version !== 3 || typeof map.mappings !== "string") fail("Not a version 3 source map with mappings.");
  if (map.sections) fail("Index source maps (sections) are not accepted; upload the composed map.");
  return map;
}

async function upload({ server, accessKey, app, deployment, label, sourcemap, fetchImpl = globalThis.fetch }) {
  server = server || process.env.CODEPUSH_SERVER_URL;
  accessKey = accessKey || process.env.CODEPUSH_ACCESS_KEY;
  if (!server || !accessKey) fail("Set --server and --access-key (or CODEPUSH_SERVER_URL / CODEPUSH_ACCESS_KEY).");
  if (!app || !deployment || !label || !sourcemap) fail("upload needs --app, --deployment, --label and --sourcemap");
  if (!fs.existsSync(sourcemap)) fail(`Not found: ${sourcemap}`);
  const text = fs.readFileSync(sourcemap, "utf8");
  validateSourceMap(text);
  const url =
    `${String(server).replace(/\/$/, "")}/apps/${encodeURIComponent(app)}/deployments/${encodeURIComponent(deployment)}` +
    `/releases/${encodeURIComponent(label)}/sourcemap`;
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${accessKey}`, "Content-Type": "application/json", Accept: "application/json" },
    body: text,
  });
  const body = await res.text();
  if (res.status !== 201 && res.status !== 200) fail(`Upload failed: ${res.status} ${body}`);
  let result = null;
  try {
    result = JSON.parse(body).sourceMap || null;
  } catch {
    // keep null
  }
  return result;
}

async function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];
  if (command === "compose") {
    const out = compose(args);
    console.log(`Composed source map: ${out}`);
  } else if (command === "upload") {
    const result = await upload({ ...args, sourcemap: args.sourcemap || args._[1] });
    console.log(
      `Uploaded the source map of ${args.label}` +
        (result ? ` (${result.sources} sources, ${result.size} bytes, sourcesContent: ${result.hasSourcesContent})` : ""),
    );
  } else {
    console.log(
      [
        "Usage:",
        "  codepush-sourcemap compose --packager <bundle.map> --hermes <bundle.hbc.map> --out <composed.map>",
        "  codepush-sourcemap upload --app <name> --deployment <name> --label <vN> --sourcemap <file> [--server <url>] [--access-key <key>]",
      ].join("\n"),
    );
    if (command && command !== "help" && command !== "--help") process.exitCode = 2;
  }
}

module.exports = { compose, upload, validateSourceMap, parseArgs };

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e && e.userFacing ? e.message : e);
    process.exit(1);
  });
}
