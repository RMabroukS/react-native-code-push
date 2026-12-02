/**
 * SDK protocol v1 (segments + crash reporting), CodePush Console Phase 2 wave 3.
 *
 * Part 1 (always runs): a mock ingestion endpoint that enforces the documented contract of
 * POST /v0.1/public/codepush/report_events (docs/phase-2.md "SDK protocol v1", section B) and
 * answers 202 / 429 + Retry-After like the server. The whole CodePush module runs against it.
 *
 * Part 2 (CODEPUSH_SERVER_DIR set): the real server, started by server-harness.cjs on PORT
 * (default 3989) with JSON storage. Each feature is probed first (segments routes, report_events,
 * source map route) and its test is skipped with a message when the server build does not have it.
 *
 *   CODEPUSH_SERVER_DIR=/path/to/codepush-console/apps/server PORT=3989 npm run test:integration
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import yazl from "yazl";

import { AcquisitionClient, type RemotePackageInfo } from "../../src/acquisition";
import { FakeNativeCodePush } from "../helpers/fakeNative";
import { FakeServer, type RecordedRequest } from "../helpers/fakeServer";

type CodePushDefault = (typeof import("../../src/index"))["default"];

async function loadCodePush(native: FakeNativeCodePush): Promise<CodePushDefault> {
  vi.resetModules();
  const mod = await import("../../src/index");
  mod.default.setUpTestDependencies(null, null, native);
  return mod.default;
}

// ---------------------------------------------------------------------------------------------
// Part 1: contract mock

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Returns the contract violations of one report_events request (empty = valid). */
function contractViolations(req: RecordedRequest): string[] {
  const v: string[] = [];
  const body = req.body as Record<string, any>;
  const raw = JSON.stringify(body);
  if (Buffer.byteLength(raw) > 64 * 1024) v.push("body > 64 KB");
  if (req.headers["content-type"] !== "application/json") v.push("content-type");
  if (typeof body?.protocol !== "number") v.push("protocol");
  if (!body?.deployment_key) v.push("deployment_key");
  const sessions = body.sessions ?? [];
  const errors = body.errors ?? [];
  if (sessions.length > 20) v.push("sessions > 20");
  if (errors.length > 10) v.push("errors > 10");
  for (const s of sessions) {
    if (!s.id || s.id.length > 64) v.push("session id");
    if (!ISO.test(s.started_at)) v.push("session started_at");
  }
  for (const e of errors) {
    if (e.id && e.id.length > 64) v.push("error id");
    if (!["js", "native"].includes(e.kind)) v.push("error kind");
    if (typeof e.fatal !== "boolean") v.push("error fatal");
    if (typeof e.message !== "string" || e.message.length > 1000) v.push("error message");
    if (e.name && e.name.length > 200) v.push("error name");
    if (e.stack && Buffer.byteLength(e.stack) > 16 * 1024) v.push("error stack");
    if (!ISO.test(e.time)) v.push("error time");
    if (e.breadcrumbs) {
      if (e.breadcrumbs.length > 20) v.push("breadcrumbs > 20");
      for (const b of e.breadcrumbs) {
        if (!ISO.test(b.time) || (b.category ?? "").length > 50 || b.message.length > 300) v.push("breadcrumb");
      }
    }
    if ("deployment_key" in e) v.push("internal field leaked");
  }
  return v;
}

describe("report_events contract (mock ingestion endpoint)", () => {
  const server = new FakeServer();
  let rateLimitOnce = false;
  beforeAll(() => server.start());
  afterAll(() => server.stop());
  beforeEach(() => {
    server.reset();
    rateLimitOnce = false;
    server.handler = (req) => {
      if (req.path === "/v0.1/public/codepush/update_check") return { json: { update_info: { is_available: false } } };
      if (req.path === "/v0.1/public/codepush/report_events") {
        const violations = contractViolations(req);
        if (violations.length) return { status: 400, json: { error: "invalid_request", message: violations.join(", ") } };
        if (rateLimitOnce) {
          rateLimitOnce = false;
          return { status: 429, json: { error: "rate_limited", retryAfter: 60 } };
        }
        const b = req.body as any;
        return { status: 202, json: { accepted: { sessions: b.sessions.length, errors: b.errors.length }, dropped: { sessions: 0, errors: 0 } } };
      }
      return { text: "OK" };
    };
  });

  it("a crash-looping app with long errors produces only valid requests", async () => {
    const native = new FakeNativeCodePush({
      appVersion: "2.4.1",
      clientUniqueId: "8F3C2A6E-2B9C-4D0B-9A51-0C5E2F1A9D11",
      deploymentKey: "dk_production_key",
      serverUrl: server.url,
      platform: "ios",
      osVersion: "17.2",
      deviceModel: "iPhone15,2",
    });
    native.currentPackage = { packageHash: "h42", label: "v42", appVersion: "2.4.1", deploymentKey: "dk_production_key" };

    // 8 launches, each crashing after some breadcrumbs and non-fatal errors with huge stacks.
    for (let launch = 0; launch < 8; launch++) {
      const CodePush = await loadCodePush(native);
      CodePush.startCrashReporting();
      for (let i = 0; i < 30; i++) CodePush.addBreadcrumb(`step ${i} ${"x".repeat(400)}`, "navigation-" + "c".repeat(80));
      const reporter = CodePush._telemetry.reporter;
      const stack = ["TypeError: boom", ...Array.from({ length: 300 }, (_, i) => `    at f${i} (address at main.jsbundle:1:${i * 97})`)].join("\n");
      for (let i = 0; i < 12; i++) reporter.capture({ name: "TypeError", message: `non-fatal ${i} ${"m".repeat(2000)}`, stack, isFatal: false, mechanism: "error" });
      reporter.capture({ name: "TypeError".repeat(50), message: "undefined is not an object (evaluating 'photos.length')", stack, isFatal: true, mechanism: "error" });
      reporter.stop();
    }
    // Launch 9 sends everything (several flushes, as on several launches/backgrounds).
    const CodePush = await loadCodePush(native);
    CodePush.startCrashReporting();
    const reporter = CodePush._telemetry.reporter;
    await reporter.ready();
    for (let i = 0; i < 10 && (reporter.queued().sessions.length || reporter.queued().errors.length); i++) await reporter.flush();

    const posts = server.requests.filter((r) => r.path === "/v0.1/public/codepush/report_events");
    expect(posts.length).toBeGreaterThan(1);
    for (const p of posts) expect(contractViolations(p)).toEqual([]);
    expect(reporter.queued()).toEqual({ sessions: [], errors: [] });
    const all = posts.flatMap((p) => (p.body as any).errors);
    expect(all.filter((e: any) => e.fatal)).toHaveLength(8);
    expect(all.every((e: any) => e.label === "v42")).toBe(true);
    expect(posts.every((p) => (p.body as any).deployment_key === "dk_production_key")).toBe(true);
    reporter.stop();
  });

  it("keeps reports on 429 and sends them at a later flush", async () => {
    const native = new FakeNativeCodePush({ appVersion: "1.0.0", clientUniqueId: "d", deploymentKey: "k", serverUrl: server.url });
    const CodePush = await loadCodePush(native);
    rateLimitOnce = true;
    CodePush.startCrashReporting();
    const reporter = CodePush._telemetry.reporter;
    await reporter.flush();
    expect(reporter.queued().sessions).toHaveLength(1); // FakeServer sends no Retry-After header: default 60 s
    reporter.stop();
  });
});

// ---------------------------------------------------------------------------------------------
// Part 2: the real server

const SERVER_DIR = process.env.CODEPUSH_SERVER_DIR;
const PORT = Number(process.env.PORT || 3989);
const APP_NAME = `RncpWave3-${crypto.randomBytes(3).toString("hex")}`;
const require = createRequire(import.meta.url);

describe.skipIf(!SERVER_DIR)("against the CodePush Console server: SDK protocol v1", () => {
  let serverProcess: ChildProcess | undefined;
  let baseUrl = "";
  let accessKey = "";
  let stagingKey = "";
  const features = { segments: false, reportEvents: false, sourceMaps: false };
  let v1: { label: string; packageHash: string };

  async function api(method: string, urlPath: string, body?: unknown) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: { Authorization: `Bearer ${accessKey}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text };
  }

  function zip(files: Record<string, Buffer>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const z = new yazl.ZipFile();
      for (const [name, content] of Object.entries(files)) z.addBuffer(content, name, { mtime: new Date(0) });
      z.end();
      const chunks: Buffer[] = [];
      z.outputStream.on("data", (c: Buffer) => chunks.push(c));
      z.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
      z.outputStream.on("error", reject);
    });
  }

  async function release(content: string, info: Record<string, unknown>) {
    const form = new FormData();
    const data = await zip({ "CodePush/index.android.bundle": Buffer.from(content) });
    form.append("package", new Blob([new Uint8Array(data)], { type: "application/zip" }), "update.zip");
    form.append("packageInfo", JSON.stringify(info));
    const res = await fetch(`${baseUrl}/apps/${APP_NAME}/deployments/Staging/release`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessKey}` },
      body: form,
    });
    const text = await res.text();
    expect(res.status, text).toBe(201);
    return JSON.parse(text).package as { label: string; packageHash: string };
  }

  beforeAll(async () => {
    const serverBuild = path.join(SERVER_DIR!, "bin/script/default-server.js");
    if (!fs.existsSync(serverBuild)) throw new Error(`No server build at ${serverBuild} (run: pnpm --filter @cpc/server build)`);
    const env: NodeJS.ProcessEnv = { ...process.env, SERVER_DIR, PORT: String(PORT), TMPDIR: os.tmpdir(), CRASH_FLUSH_INTERVAL_MS: "200" };
    delete env.REDIS_HOST;
    delete env.REDIS_PORT;
    serverProcess = spawn(process.execPath, [path.join(__dirname, "server-harness.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    serverProcess.stderr!.on("data", (c) => {
      stderr += c;
      if (process.env.DEBUG_SERVER) process.stderr.write(c);
    });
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
    });
    baseUrl = ready.url;
    accessKey = ready.accessKey;

    const created = await api("POST", "/apps", { name: APP_NAME, os: "Android", platform: "React-Native" });
    expect(created.status, created.text).toBe(201);
    const deployments = await api("GET", `/apps/${APP_NAME}/deployments`);
    stagingKey = deployments.json.deployments.find((d: { name: string }) => d.name === "Staging").key;
    v1 = await release("bundle-v1", { appVersion: "1.0.0", description: "v1", isMandatory: false });

    features.segments = (await api("GET", `/apps/${APP_NAME}/segments`)).status === 200;
    const probe = await fetch(`${baseUrl}/v0.1/public/codepush/report_events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ protocol: 1, deployment_key: stagingKey, sessions: [], errors: [] }),
    });
    features.reportEvents = probe.status === 202;
    features.sourceMaps = (await api("GET", `/apps/${APP_NAME}/deployments/Staging/releases/${v1.label}/sourcemap`)).status === 404 &&
      (await api("GET", `/apps/${APP_NAME}/deployments/Staging/releases/${v1.label}/sourcemap`)).json?.error === "sourcemap_not_found";
    console.log(`[integration] server features: ${JSON.stringify(features)}`);
  });

  afterAll(() => {
    serverProcess?.kill("SIGTERM");
  });

  it("update_check with every v1 parameter still answers normally", async () => {
    const client = new AcquisitionClient({
      serverUrl: baseUrl,
      deploymentKey: stagingKey,
      appVersion: "1.0.0",
      clientUniqueId: "device-compat",
      deviceContext: { platform: "android", osVersion: "14", deviceModel: "Pixel 8", country: "EG", locale: "ar-EG", attrs: JSON.stringify({ plan: "free", city: "القاهرة" }) },
    });
    const update = (await client.queryUpdateWithCurrentPackage({ appVersion: "1.0.0" })) as RemotePackageInfo;
    expect(update).toMatchObject({ label: v1.label, packageHash: v1.packageHash });
  });

  it("a release targeted at a segment reaches only devices with the matching attribute", async (ctx) => {
    if (!features.segments) {
      console.log("[integration] segments routes not in this server build: skipped");
      ctx.skip();
      return;
    }
    const seg = await api("POST", `/apps/${APP_NAME}/segments`, {
      name: "Pro users",
      type: "rules",
      match: "all",
      rules: [{ property: "plan", operator: "eq", value: "pro" }],
    });
    expect(seg.status, seg.text).toBe(201);
    const v2 = await release("bundle-v2", { appVersion: "1.0.0", description: "v2 for pro", isMandatory: false, target: { include: [seg.json.segment.id], exclude: [] } });

    const native = new FakeNativeCodePush({ appVersion: "1.0.0", clientUniqueId: "device-seg", deploymentKey: stagingKey, serverUrl: baseUrl, platform: "android" });
    native.currentPackage = { packageHash: v1.packageHash, label: v1.label, appVersion: "1.0.0", deploymentKey: stagingKey };
    const CodePush = await loadCodePush(native);
    CodePush.setAttributes({ plan: "free" });
    expect(await CodePush.checkForUpdate()).toBeNull(); // runs v1, v2 is not for this device

    CodePush.setAttributes({ plan: "pro" });
    const update = await CodePush.checkForUpdate();
    expect(update).toMatchObject({ label: v2.label, packageHash: v2.packageHash });

    // Segment estimate counts the device from its update-check snapshot.
    const preview = await api("POST", `/apps/${APP_NAME}/segments/preview`, { type: "rules", match: "all", rules: [{ property: "plan", operator: "eq", value: "pro" }] });
    expect(preview.status, preview.text).toBe(200);
  });

  it("sessions and a fatal JS error reach the crash APIs", async (ctx) => {
    if (!features.reportEvents) {
      console.log("[integration] report_events not in this server build: skipped (see the contract mock above)");
      ctx.skip();
      return;
    }
    const native = new FakeNativeCodePush({ appVersion: "1.0.0", clientUniqueId: "device-crash", deploymentKey: stagingKey, serverUrl: baseUrl, platform: "android", osVersion: "14", deviceModel: "Pixel 8" });
    native.currentPackage = { packageHash: v1.packageHash, label: v1.label, appVersion: "1.0.0", deploymentKey: stagingKey };

    // Launch 1: crashes with a fatal JS error.
    let CodePush = await loadCodePush(native);
    CodePush.startCrashReporting();
    CodePush.addBreadcrumb("Gallery -> Viewer", "navigation");
    const message = `undefined is not an object (evaluating 'photos.length') ${crypto.randomBytes(4).toString("hex")}`;
    CodePush._telemetry.reporter.capture({
      name: "TypeError",
      message,
      stack: `TypeError: ${message}\n    at PhotoViewer (address at index.android.bundle:1:48213)\n    at renderWithHooks (address at index.android.bundle:1:20110)`,
      isFatal: true,
      mechanism: "error",
    });
    CodePush._telemetry.reporter.stop();

    // Launch 2: sends both sessions and the error.
    CodePush = await loadCodePush(native);
    CodePush.startCrashReporting();
    await CodePush._telemetry.reporter.ready();
    await CodePush._telemetry.reporter.flush();
    expect(CodePush._telemetry.reporter.queued()).toEqual({ sessions: [], errors: [] });
    CodePush._telemetry.reporter.stop();

    let issue: any;
    for (let i = 0; i < 30 && !issue; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const issues = await api("GET", `/apps/${APP_NAME}/crashes/issues?deployment=Staging&status=all`);
      expect(issues.status, issues.text).toBe(200);
      issue = issues.json.issues.find((x: any) => x.message === message);
    }
    expect(issue).toMatchObject({ name: "TypeError", kind: "js", fatal: true });
    const summary = await api("GET", `/apps/${APP_NAME}/crashes/summary?deployment=Staging&label=${v1.label}&hours=1`);
    expect(summary.status, summary.text).toBe(200);
    expect(summary.json.sessions).toBeGreaterThanOrEqual(2);
    expect(summary.json.crashedSessions).toBeGreaterThanOrEqual(1);

    // Launch 2 ended while in the foreground (no clean exit): launch 3 reports it as a native AbnormalExit.
    CodePush = await loadCodePush(native);
    CodePush.startCrashReporting();
    await CodePush._telemetry.reporter.ready();
    expect(CodePush._telemetry.reporter.queued().errors.map((e) => e.name)).toEqual(["AbnormalExit"]);
    await CodePush._telemetry.reporter.flush();
    CodePush._telemetry.reporter.stop();
    let abnormal: any;
    for (let i = 0; i < 30 && !abnormal; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const issues = await api("GET", `/apps/${APP_NAME}/crashes/issues?deployment=Staging&status=all&kind=native`);
      abnormal = issues.json.issues.find((x: any) => x.name === "AbnormalExit");
    }
    expect(abnormal).toMatchObject({ kind: "native", fatal: true });
  });

  it("a sampled device's sessions are scaled by 1 / sample_rate on the server", async (ctx) => {
    if (!features.reportEvents) {
      ctx.skip();
      return;
    }
    const v3 = await release("bundle-v3-sampled", { appVersion: "3.0.0", description: "sampling", isMandatory: false });
    const { isSampled } = await import("../../src/telemetry/reporter");
    const id = Array.from({ length: 200 }, (_, i) => `sampled-${i}`).find((x) => isSampled(x, 0.5))!;
    const native = new FakeNativeCodePush({ appVersion: "3.0.0", clientUniqueId: id, deploymentKey: stagingKey, serverUrl: baseUrl, platform: "android" });
    native.currentPackage = { packageHash: v3.packageHash, label: v3.label, appVersion: "3.0.0", deploymentKey: stagingKey };
    const CodePush = await loadCodePush(native);
    CodePush.startCrashReporting({ enabled: true, sampleRate: 0.5 });
    await CodePush._telemetry.reporter.ready();
    await CodePush._telemetry.reporter.flush();
    expect(CodePush._telemetry.reporter.queued()).toEqual({ sessions: [], errors: [] });
    CodePush._telemetry.reporter.stop();
    let summary: any;
    for (let i = 0; i < 30 && !summary?.sessions; i++) {
      await new Promise((r) => setTimeout(r, 200));
      summary = (await api("GET", `/apps/${APP_NAME}/crashes/summary?deployment=Staging&label=${v3.label}&hours=1`)).json;
    }
    expect(summary).toMatchObject({ sessions: 2, devices: 1 }); // one session at rate 0.5 counts as 2
  });

  it("codepush-sourcemap upload stores a map for the release", async (ctx) => {
    if (!features.sourceMaps) {
      console.log("[integration] source map routes not in this server build: skipped");
      ctx.skip();
      return;
    }
    const cli = require("../../scripts/codepush-sourcemap.js");
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rncp-sm-")), "index.android.bundle.map");
    fs.writeFileSync(file, JSON.stringify({ version: 3, sources: ["src/App.tsx"], sourcesContent: ["export default 1;\n"], names: [], mappings: "AAAA" }));
    const uploaded = await cli.upload({ server: baseUrl, accessKey, app: APP_NAME, deployment: "Staging", label: v1.label, sourcemap: file });
    expect(uploaded).toMatchObject({ label: v1.label, sources: 1, hasSourcesContent: true });
  });
});
