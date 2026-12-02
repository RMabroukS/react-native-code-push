/**
 * Integration test against the real CodePush Console server (fork of microsoft/code-push-server).
 *
 * Starts the server with JSON (in-memory) storage on PORT (default 3971), releases Hermes-style
 * update zips through the management API, then drives the library's acquisition client and the
 * full CodePush.sync() flow (with an in-memory native module) against it:
 *   update_check -> download (real blob) -> report_status/download -> install -> report_status/deploy
 *
 * The native side is simulated in JS (unzip + the folder-hash algorithm of
 * CodePushUpdateUtils.verifyFolderHash, and the diff-apply logic of
 * copyNecessaryFilesFromCurrentPackage), so this verifies the protocol and the package format, not
 * the iOS/Android code itself.
 *
 *   CODEPUSH_SERVER_DIR=/path/to/codepush-console/apps/server npm run test:integration
 *
 * Skipped when CODEPUSH_SERVER_DIR is not set. If `redis-server` is on PATH (or REDIS_HOST/PORT are
 * set), metrics are enabled and the report_status counters are checked too.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import yauzl from "yauzl";
import yazl from "yazl";

import { AcquisitionClient, type RemotePackageInfo } from "../../src/acquisition";
import { FakeNativeCodePush } from "../helpers/fakeNative";

const SERVER_DIR = process.env.CODEPUSH_SERVER_DIR;
const PORT = Number(process.env.PORT || 3971);
const APP_NAME = `RncpIntegration-${crypto.randomBytes(3).toString("hex")}`;

// Hermes bytecode files start with this magic number (HermesBytecodeFileMagic, little endian).
const HERMES_MAGIC = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]);

type Files = Record<string, Buffer>;

let serverProcess: ChildProcess | undefined;
let redisProcess: ChildProcess | undefined;
let baseUrl = "";
let accessKey = "";
let stagingKey = "";
let metricsEnabled = false;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function startRedis(): Promise<{ host: string; port: number } | null> {
  if (process.env.REDIS_HOST && process.env.REDIS_PORT) {
    return { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) };
  }
  if (spawnSync("which", ["redis-server"]).status !== 0) return null;
  const port = await freePort();
  redisProcess = spawn("redis-server", ["--port", String(port), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, "127.0.0.1", () => {
        s.end();
        resolve(true);
      });
      s.on("error", () => resolve(false));
    });
    if (ok) return { host: "127.0.0.1", port };
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

async function api(method: string, urlPath: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { Authorization: `Bearer ${accessKey}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text };
}

function makeZip(files: Files): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const [name, content] of Object.entries(files)) zip.addBuffer(content, name, { mtime: new Date(0) });
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on("data", (c: Buffer) => chunks.push(c));
    zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on("error", reject);
  });
}

function unzip(buffer: Buffer): Promise<Files> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) return reject(err);
      const files: Files = {};
      zipfile.readEntry();
      zipfile.on("entry", (entry: yauzl.Entry) => {
        if (/\/$/.test(entry.fileName)) return zipfile.readEntry();
        zipfile.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e);
          const chunks: Buffer[] = [];
          stream.on("data", (c: Buffer) => chunks.push(c));
          stream.on("end", () => {
            files[entry.fileName] = Buffer.concat(chunks);
            zipfile.readEntry();
          });
        });
      });
      zipfile.on("end", () => resolve(files));
      zipfile.on("error", reject);
    });
  });
}

/** Same algorithm as CodePushUpdateUtils.verifyFolderHash (Android) / CodePushUpdateUtils.m (iOS). */
function folderHash(files: Files): string {
  const ignored = (p: string) =>
    p.startsWith("__MACOSX/") || p === ".DS_Store" || p.endsWith("/.DS_Store") || p === ".codepushrelease" || p.endsWith("/.codepushrelease");
  const manifest = Object.entries(files)
    .filter(([p]) => !ignored(p))
    .map(([p, content]) => `${p}:${crypto.createHash("sha256").update(content).digest("hex")}`)
    .sort();
  return crypto.createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

/** Same logic as the native download step for a diff update (hotcodepush.json + changed files). */
function applyDiff(current: Files, diff: Files): Files {
  const result: Files = { ...current };
  const manifest = JSON.parse(diff["hotcodepush.json"].toString("utf8")) as { deletedFiles: string[] };
  for (const deleted of manifest.deletedFiles) delete result[deleted];
  for (const [p, content] of Object.entries(diff)) if (p !== "hotcodepush.json") result[p] = content;
  return result;
}

/** Finds the JS bundle like CodePushUpdateUtils.findJSBundleInUpdateContents. */
function findBundle(files: Files, bundleName: string): string | undefined {
  return Object.keys(files).find((p) => p === bundleName || p.endsWith(`/${bundleName}`));
}

async function release(files: Files, info: { appVersion: string; description: string; isMandatory: boolean }) {
  const zip = await makeZip(files);
  const form = new FormData();
  form.append("package", new Blob([new Uint8Array(zip)], { type: "application/zip" }), "update.zip");
  form.append("packageInfo", JSON.stringify(info));
  const res = await fetch(`${baseUrl}/apps/${APP_NAME}/deployments/Staging/release`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessKey}` },
    body: form,
  });
  const text = await res.text();
  expect(res.status, text).toBe(201);
  return JSON.parse(text).package as { label: string; packageHash: string; blobUrl: string; size: number };
}

const v1Files: Files = {
  "CodePush/index.android.bundle": Buffer.concat([HERMES_MAGIC, Buffer.from("hermes-bytecode-v1-" + "x".repeat(2000))]),
  "CodePush/drawable-mdpi/src_logo.png": Buffer.from("png-v1"),
  "CodePush/raw/keep.txt": Buffer.from("unchanged"),
};
const v2Files: Files = {
  "CodePush/index.android.bundle": Buffer.concat([HERMES_MAGIC, Buffer.from("hermes-bytecode-v2-" + "y".repeat(2000))]),
  "CodePush/drawable-mdpi/src_logo.png": Buffer.from("png-v2"),
  "CodePush/raw/keep.txt": Buffer.from("unchanged"),
};

let v1: { label: string; packageHash: string; blobUrl: string };
let v2: { label: string; packageHash: string; blobUrl: string };

describe.skipIf(!SERVER_DIR)("against the CodePush Console server (JSON storage)", () => {
  beforeAll(async () => {
    const serverBuild = path.join(SERVER_DIR!, "bin/script/default-server.js");
    if (!fs.existsSync(serverBuild)) throw new Error(`No server build at ${serverBuild} (run: pnpm --filter @cpc/server build)`);

    const redis = await startRedis();
    metricsEnabled = !!redis;
    const env: NodeJS.ProcessEnv = { ...process.env, SERVER_DIR, PORT: String(PORT), TMPDIR: os.tmpdir() };
    if (redis) {
      env.REDIS_HOST = redis.host;
      env.REDIS_PORT = String(redis.port);
      env.REDIS_TLS = process.env.REDIS_TLS ?? "false"; // local redis-server has no TLS
    } else {
      delete env.REDIS_HOST;
      delete env.REDIS_PORT;
    }

    serverProcess = spawn(process.execPath, [path.join(__dirname, "server-harness.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    serverProcess.stderr!.on("data", (c) => (stderr += c));
    const ready = await new Promise<{ url: string; accessKey: string }>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error(`server did not start: ${stderr}`)), 60000);
      serverProcess!.stdout!.on("data", (c) => {
        out += c;
        const m = out.match(/READY (\{.*\})/);
        if (m) {
          clearTimeout(timer);
          resolve(JSON.parse(m[1]));
        }
      });
      serverProcess!.on("exit", (code) => reject(new Error(`server exited (${code}): ${stderr}`)));
      serverProcess!.stderr!.on("data", (c) => {
        if (process.env.DEBUG_SERVER) process.stderr.write(c);
      });
    });
    baseUrl = ready.url;
    accessKey = ready.accessKey;

    const created = await api("POST", "/apps", { name: APP_NAME, os: "Android", platform: "React-Native" });
    expect(created.status, created.text).toBe(201);
    const deployments = await api("GET", `/apps/${APP_NAME}/deployments`);
    expect(deployments.status).toBe(200);
    stagingKey = deployments.json.deployments.find((d: { name: string }) => d.name === "Staging").key;
    expect(stagingKey).toBeTruthy();

    v1 = await release(v1Files, { appVersion: "1.0.0", description: "first", isMandatory: false });
  });

  afterAll(async () => {
    serverProcess?.kill("SIGTERM");
    redisProcess?.kill("SIGTERM");
  });

  const client = (clientUniqueId = "device-A") =>
    new AcquisitionClient({ serverUrl: baseUrl, deploymentKey: stagingKey, appVersion: "1.0.0", clientUniqueId });

  it("the server's packageHash equals the native folder hash of the zip contents", () => {
    expect(v1.label).toBe("v1");
    expect(v1.packageHash).toBe(folderHash(v1Files));
  });

  it("update_check -> download -> report_status/download for a fresh install", async () => {
    const update = (await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0" })) as RemotePackageInfo;
    expect(update).toMatchObject({
      deploymentKey: stagingKey,
      label: "v1",
      appVersion: "1.0.0",
      isMandatory: false,
      packageHash: v1.packageHash,
      description: "first",
    });
    expect(update.downloadUrl).toMatch(/^http/);

    const zip = Buffer.from(await (await fetch(update.downloadUrl)).arrayBuffer());
    expect(zip.length).toBe(update.packageSize);
    const files = await unzip(zip);
    expect(folderHash(files)).toBe(update.packageHash);
    const bundlePath = findBundle(files, "index.android.bundle");
    expect(bundlePath).toBe("CodePush/index.android.bundle");
    expect(files[bundlePath!].subarray(0, 8).equals(HERMES_MAGIC)).toBe(true); // Hermes bytecode kept byte-for-byte

    await client().reportStatusDownload({ label: update.label });
    await client().reportStatusDeploy({ label: update.label, appVersion: "1.0.0" }, "DeploymentSucceeded", "1.0.0", stagingKey);
  });

  it("no update when the client already runs the latest release; binary mismatch for an older binary", async () => {
    expect(await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0", packageHash: v1.packageHash, label: "v1" })).toBeNull();
    expect(await client().queryUpdateWithCurrentPackage({ appVersion: "2.0.0" })).toBeNull();
    expect(await client().queryUpdateWithCurrentPackage({ appVersion: "0.9.0" })).toEqual({ updateAppVersion: true, appVersion: "1.0.0" });
  });

  it("rejects a bad deployment key with a 4xx CodePushHttpError", async () => {
    const bad = new AcquisitionClient({ serverUrl: baseUrl, deploymentKey: "", appVersion: "1.0.0" });
    await expect(bad.queryUpdateWithCurrentPackage({ appVersion: "1.0.0" })).rejects.toMatchObject({ statusCode: 400 });
    const unknown = new AcquisitionClient({ serverUrl: baseUrl, deploymentKey: "does-not-exist", appVersion: "1.0.0" });
    const err = await unknown.queryUpdateWithCurrentPackage({ appVersion: "1.0.0" }).catch((e) => e);
    expect(err.statusCode).toBeGreaterThanOrEqual(400);
    expect(err.statusCode).toBeLessThan(500);
  });

  it("a newer mandatory release is offered to v1 clients (diff update applies to the same hash)", async () => {
    v2 = await release(v2Files, { appVersion: "1.0.0", description: "second", isMandatory: true });
    expect(v2.label).toBe("v2");
    expect(v2.packageHash).toBe(folderHash(v2Files));

    // The server builds diff packages in the background; poll until the v1 -> v2 diff is offered.
    let update: RemotePackageInfo | null = null;
    let diffSeen = false;
    for (let i = 0; i < 40 && !diffSeen; i++) {
      update = (await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0", packageHash: v1.packageHash, label: "v1" })) as RemotePackageInfo;
      diffSeen = !!update && update.downloadUrl !== v2.blobUrl && !update.downloadUrl.endsWith(new URL(v2.blobUrl).pathname);
      if (!diffSeen) await new Promise((r) => setTimeout(r, 250));
    }
    expect(update).toMatchObject({ label: "v2", isMandatory: true, packageHash: v2.packageHash });

    const downloaded = await unzip(Buffer.from(await (await fetch(update!.downloadUrl)).arrayBuffer()));
    const contents = downloaded["hotcodepush.json"] ? applyDiff(v1Files, downloaded) : downloaded;
    if (diffSeen) {
      expect(downloaded["hotcodepush.json"]).toBeDefined();
      expect(downloaded["CodePush/raw/keep.txt"]).toBeUndefined(); // unchanged files are not in the diff
    }
    expect(folderHash(contents)).toBe(v2.packageHash);
    console.log(`[integration] v1 -> v2 served as ${diffSeen ? "a diff package" : "a full package"}`);
  });

  it("CodePush.sync() + notifyAppReady() end to end (native side simulated)", async () => {
    vi.resetModules();
    const { default: CodePush, SyncStatus, InstallMode } = await import("../../src/index");
    const native = new FakeNativeCodePush({ appVersion: "1.0.0", clientUniqueId: "device-B", deploymentKey: stagingKey, serverUrl: baseUrl });
    CodePush.setUpTestDependencies(null, null, native);

    const statuses: number[] = [];
    const result = await CodePush.sync({ installMode: InstallMode.ON_NEXT_RESTART, mandatoryInstallMode: InstallMode.ON_NEXT_RESUME }, (s: number) =>
      statuses.push(s),
    );
    expect(result).toBe(SyncStatus.UPDATE_INSTALLED);
    expect(statuses).toEqual([SyncStatus.CHECKING_FOR_UPDATE, SyncStatus.DOWNLOADING_PACKAGE, SyncStatus.INSTALLING_UPDATE, SyncStatus.UPDATE_INSTALLED]);
    // v2 is mandatory -> mandatoryInstallMode
    expect(native.installs[0].installMode).toBe(InstallMode.ON_NEXT_RESUME);
    expect(native.installs[0].pkg).toMatchObject({ label: "v2", packageHash: v2.packageHash });
    // What the native module downloaded is the real package from the server.
    expect(folderHash(await unzip(Buffer.from(native.lastDownloadBytes!)))).toBe(v2.packageHash);

    // Next app start: native reports the first run of v2; JS sends report_status/deploy.
    native.statusReports.push({
      status: "DeploymentSucceeded",
      package: { ...native.currentPackage },
      previousLabelOrAppVersion: "1.0.0",
      previousDeploymentKey: stagingKey,
    });
    vi.resetModules();
    const { default: CodePushAfterRestart } = await import("../../src/index");
    CodePushAfterRestart.setUpTestDependencies(null, null, native);
    await CodePushAfterRestart.notifyAppReady();
    await vi.waitFor(() => expect(native.recorded).toHaveLength(1), { timeout: 5000 });
    expect(native.savedForRetry).toHaveLength(0); // the server accepted the report

    // The running update is now the latest: nothing more to do.
    expect(await CodePushAfterRestart.checkForUpdate()).toBeNull();
  });

  it("metrics reflect the download/deploy reports (needs Redis)", async (ctx) => {
    if (!metricsEnabled) {
      ctx.skip();
      return;
    }
    let metrics: Record<string, { active: number; downloaded?: number; installed?: number; failed?: number }> = {};
    for (let i = 0; i < 20; i++) {
      const res = await api("GET", `/apps/${APP_NAME}/deployments/Staging/metrics`);
      expect(res.status, res.text).toBe(200);
      metrics = res.json.metrics;
      if (metrics.v2?.installed) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    console.log("[integration] metrics:", JSON.stringify(metrics));
    expect(metrics.v1).toMatchObject({ downloaded: 1, installed: 1 });
    expect(metrics.v2).toMatchObject({ downloaded: 1, installed: 1 });
    expect(metrics.v2.active).toBeGreaterThanOrEqual(1);
  });
});
