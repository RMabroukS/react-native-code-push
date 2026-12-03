import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AcquisitionClient, deviceContextParams } from "../../src/acquisition";
import { BreadcrumbBuffer } from "../../src/telemetry/breadcrumbs";
import { uninstallGlobalErrorHandler, type GlobalErrorHandler } from "../../src/telemetry/errorHandler";
import { CrashReporter, isSampled, LIMITS, trimStack, uuid, type ReporterDeps, type RunningPackage } from "../../src/telemetry/reporter";
import { createMemoryStorage, StorageKeys } from "../../src/telemetry/storage";
import type { NativeConfiguration } from "../../src/types";
import { FakeNativeCodePush } from "../helpers/fakeNative";
import { FakeServer } from "../helpers/fakeServer";

type Storage = ReturnType<typeof createMemoryStorage>;

let handler: GlobalErrorHandler | undefined;
const errorUtils = {
  getGlobalHandler: () => handler,
  setGlobalHandler: (h: GlobalErrorHandler) => {
    handler = h;
  },
};

class FakeAppState {
  currentState: string = "active";
  listeners = new Set<(s: string) => void>();
  addEventListener(_t: "change", l: (s: string) => void) {
    this.listeners.add(l);
    return { remove: () => this.listeners.delete(l) };
  }
  set(state: string) {
    this.currentState = state;
    [...this.listeners].forEach((l) => l(state));
  }
}

const config: NativeConfiguration = {
  appVersion: "2.4.1",
  clientUniqueId: "device-1",
  deploymentKey: "dk-prod",
  serverUrl: "http://server",
  platform: "ios",
  osVersion: "17.2",
  deviceModel: "iPhone15,2",
};

interface Harness {
  reporter: CrashReporter;
  storage: Storage;
  sent: Record<string, any>[];
  appState: FakeAppState;
  timers: (() => void)[];
  breadcrumbs: BreadcrumbBuffer;
  setResponse(r: { status: number; retryAfterMs?: number } | (() => never)): void;
  advance(ms: number): void;
}

let clock = Date.UTC(2026, 11, 2, 9, 0, 0);

function harness(opts: { storage?: Storage; running?: Partial<RunningPackage>; failed?: string[]; deps?: Partial<ReporterDeps> } = {}): Harness {
  const storage = opts.storage ?? createMemoryStorage();
  storage.set(
    StorageKeys.runningPackage,
    JSON.stringify({ label: "v42", appVersion: "2.4.1", packageHash: "hash-42", deploymentKey: "dk-prod", ...opts.running }),
  );
  const sent: Record<string, any>[] = [];
  const appState = new FakeAppState();
  const timers: (() => void)[] = [];
  let response: any = { status: 202 };
  const breadcrumbs = new BreadcrumbBuffer(20, () => clock);
  const reporter = new CrashReporter({
    storage,
    breadcrumbs,
    getConfiguration: async () => config,
    getRunningPackage: () => JSON.parse(storage.get(StorageKeys.runningPackage) || "null"),
    isFailedUpdate: async (hash) => (opts.failed ?? []).includes(hash),
    send: async (_config, body) => {
      sent.push(JSON.parse(JSON.stringify(body)));
      if (typeof response === "function") return response();
      return response;
    },
    sdkVersion: "10.0.0-alpha.2",
    now: () => clock,
    errorUtils,
    rejectionHost: null,
    appState,
    setTimeout: (fn) => timers.push(fn),
    ...opts.deps,
  });
  return {
    reporter,
    storage,
    sent,
    appState,
    timers,
    breadcrumbs,
    setResponse: (r) => (response = r),
    advance: (ms) => (clock += ms),
  };
}

beforeEach(() => {
  handler = undefined;
  clock = Date.UTC(2026, 11, 2, 9, 0, 0);
});
afterEach(() => {
  uninstallGlobalErrorHandler(errorUtils);
  handler = undefined;
});

describe("sessions", () => {
  it("records one session per start and sends it with the protocol v1 envelope", async () => {
    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 1 });
    expect(h.reporter.queued().sessions).toHaveLength(1);
    const marker = JSON.parse(h.storage.data[StorageKeys.session]);
    expect(marker).toMatchObject({ label: "v42", appVersion: "2.4.1", foreground: true });

    expect(h.timers).toHaveLength(1); // first flush a few seconds after start
    h.timers[0]();
    await h.reporter.flush();
    expect(h.sent).toHaveLength(1);
    const body = h.sent[0];
    expect(body).toEqual({
      protocol: 1,
      deployment_key: "dk-prod",
      client_unique_id: "device-1",
      app_version: "2.4.1",
      label: "v42",
      platform: "ios",
      os_version: "17.2",
      device_model: "iPhone15,2",
      sdk_version: "10.0.0-alpha.2",
      sessions: [{ id: marker.id, started_at: "2026-12-02T09:00:00.000Z", label: "v42", app_version: "2.4.1" }],
      errors: [],
    });
    expect(h.reporter.queued().sessions).toHaveLength(0);
  });

  it("flushes when the app goes to the background (at most every 30 s)", async () => {
    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 1 });
    await h.reporter.flush();
    expect(h.sent).toHaveLength(1);
    h.reporter.capture({ name: "Error", message: "a", isFatal: false, mechanism: "error" });
    const tick = () => new Promise((r) => setTimeout(r, 5));
    h.appState.set("background");
    await tick();
    expect(h.sent).toHaveLength(1); // too soon after the last flush
    h.advance(LIMITS.minFlushIntervalMs);
    h.appState.set("active");
    h.appState.set("background");
    await tick();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1].errors).toHaveLength(1);
  });
});

describe("JS errors", () => {
  it("captures a fatal error synchronously, marks the session crashed and chains the previous handler", () => {
    const previous = vi.fn();
    handler = previous;
    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 1 });
    h.breadcrumbs.add("Gallery -> Viewer", "navigation");
    const error = new TypeError("undefined is not an object (evaluating 'photos.length')");
    handler!(error, true);

    expect(previous).toHaveBeenCalledWith(error, true);
    const marker = JSON.parse(h.storage.data[StorageKeys.session]);
    expect(marker.crashed).toBe(true);
    const [queued] = h.reporter.queued().errors;
    expect(queued).toMatchObject({
      session_id: marker.id,
      fatal: true,
      kind: "js",
      name: "TypeError",
      message: "undefined is not an object (evaluating 'photos.length')",
      label: "v42",
      app_version: "2.4.1",
      deployment_key: "dk-prod",
    });
    expect(queued.stack).toContain("TypeError");
    expect(queued.breadcrumbs).toEqual([{ time: "2026-12-02T09:00:00.000Z", category: "navigation", message: "Gallery -> Viewer" }]);
  });

  it("reports a fatal error at the next launch with the label that crashed, without a second AbnormalExit", async () => {
    const storage = createMemoryStorage();
    const first = harness({ storage });
    first.reporter.start({ enabled: true, sampleRate: 1 });
    handler!(new Error("boom"), true);
    first.reporter.stop();
    uninstallGlobalErrorHandler(errorUtils);

    // Next launch: the update was rolled back on the device, the binary runs now.
    first.advance(60_000);
    const second = harness({ storage, running: { label: "", packageHash: "", deploymentKey: "" }, failed: ["hash-42"] });
    second.reporter.start({ enabled: true, sampleRate: 1 });
    await second.reporter.ready();
    await second.reporter.flush();
    expect(second.sent).toHaveLength(1);
    const body = second.sent[0];
    expect(body.label).toBe(""); // what runs now
    expect(body.deployment_key).toBe("dk-prod");
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toMatchObject({ fatal: true, kind: "js", message: "boom", label: "v42" });
    expect(body.errors[0].deployment_key).toBeUndefined();
    expect(body.sessions).toHaveLength(2);
    expect(body.sessions.map((s: any) => s.label)).toEqual(["v42", ""]);
  });

  it("records non-fatal errors once per message and at most 10 per session", () => {
    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 1 });
    for (let i = 0; i < 3; i++) h.reporter.capture({ name: "Error", message: "same", isFatal: false, mechanism: "error" });
    for (let i = 0; i < 20; i++) h.reporter.capture({ name: "Error", message: `m${i}`, isFatal: false, mechanism: "unhandled_rejection" });
    const errors = h.reporter.queued().errors;
    expect(errors).toHaveLength(LIMITS.maxNonFatalPerSession);
    expect(errors.every((e) => !e.fatal)).toBe(true);
    // A fatal error is always recorded.
    h.reporter.capture({ name: "Error", message: "fatal", isFatal: true, mechanism: "error" });
    expect(h.reporter.queued().errors).toHaveLength(LIMITS.maxNonFatalPerSession + 1);
  });

  it("cuts long fields to the protocol limits", () => {
    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 1 });
    const stack = ["Error: x", ...Array.from({ length: 200 }, (_, i) => `    at fn${i} (address at index.android.bundle:1:${i})`)].join("\n");
    h.reporter.capture({ name: "N".repeat(500), message: "m".repeat(5000), stack, isFatal: true, mechanism: "error" });
    const [e] = h.reporter.queued().errors;
    expect(e.name).toHaveLength(200);
    expect(e.message).toHaveLength(1000);
    expect(e.stack!.split("\n")).toHaveLength(LIMITS.maxStackFrames + 1);
  });

  it("never throws into the app when storage fails", () => {
    const previous = vi.fn();
    handler = previous;
    const broken = {
      get: () => {
        throw new Error("disk");
      },
      set: () => {
        throw new Error("disk");
      },
    };
    const h = harness({ deps: { storage: broken as any, getRunningPackage: () => null } });
    expect(() => h.reporter.start({ enabled: true, sampleRate: 1 })).not.toThrow();
    expect(() => handler!(new Error("x"), true)).not.toThrow();
    expect(previous).toHaveBeenCalled();
  });
});

describe("native crashes and unclean exits (next launch)", () => {
  async function relaunch(storage: Storage, running: Partial<RunningPackage> = {}, failed: string[] = []) {
    const h = harness({ storage, running, failed });
    h.reporter.start({ enabled: true, sampleRate: 1 });
    await h.reporter.ready();
    return h;
  }

  function firstSession(state = "active") {
    const storage = createMemoryStorage();
    const h = harness({ storage });
    h.appState.currentState = state;
    h.reporter.start({ enabled: true, sampleRate: 1 });
    h.breadcrumbs.add("opened settings");
    h.timers.slice(1).forEach((t) => t()); // the debounced marker write (timers[0] is the first flush)
    h.reporter.stop();
    uninstallGlobalErrorHandler(errorUtils);
    const marker = JSON.parse(storage.data[StorageKeys.session]);
    return { storage, h, marker };
  }

  it("reports the native crash marker as a fatal native error of the previous session", async () => {
    const { storage, marker } = firstSession();
    storage.set(
      StorageKeys.nativeCrash,
      JSON.stringify({ type: "java.lang.IllegalStateException", message: "bad state", stack: "java.lang.IllegalStateException: bad state\n\tat a.b(C.java:1)", time: clock + 5000, platform: "android" }),
    );
    const next = await relaunch(storage);
    const [e] = next.reporter.queued().errors;
    expect(e).toMatchObject({
      kind: "native",
      fatal: true,
      name: "java.lang.IllegalStateException",
      message: "bad state",
      session_id: marker.id,
      label: "v42",
      app_version: "2.4.1",
      time: new Date(clock + 5000).toISOString(),
    });
    expect(e.stack).toContain("C.java:1");
    expect(storage.data[StorageKeys.nativeCrash]).toBeUndefined();
  });

  it("reports an AbnormalExit when the previous session died in the foreground", async () => {
    const { storage, marker } = firstSession("active");
    const next = await relaunch(storage);
    const [e] = next.reporter.queued().errors;
    expect(e).toMatchObject({ kind: "native", fatal: true, name: "AbnormalExit", session_id: marker.id, label: "v42" });
    expect(e.breadcrumbs!.map((b) => b.message)).toContain("opened settings");
  });

  it("does not report a session that ended in the background or with a CodePush restart", async () => {
    const bg = firstSession("background");
    expect((await relaunch(bg.storage)).reporter.queued().errors).toHaveLength(0);

    const storage = createMemoryStorage();
    const h = harness({ storage });
    h.reporter.start({ enabled: true, sampleRate: 1 });
    h.reporter.markCleanExit();
    h.reporter.stop();
    uninstallGlobalErrorHandler(errorUtils);
    expect((await relaunch(storage)).reporter.queued().errors).toHaveLength(0);
  });

  it("a session that went back to the foreground after a clean-exit request is not clean any more", async () => {
    const storage = createMemoryStorage();
    const h = harness({ storage });
    h.reporter.start({ enabled: true, sampleRate: 1 });
    h.reporter.markCleanExit(); // restart was refused (disallowRestart)
    h.appState.set("background");
    h.appState.set("active");
    await h.reporter.flush(); // the background flush started by the state change
    h.reporter.stop();
    uninstallGlobalErrorHandler(errorUtils);
    const r = await relaunch(storage);
    expect(r.reporter.queued().errors.map((e) => e.name)).toEqual(["AbnormalExit"]);
  });

  it("ignores a package change by an update (not rolled back), reports it when the package was rolled back", async () => {
    const updated = firstSession("active");
    expect((await relaunch(updated.storage, { label: "v43", packageHash: "hash-43" })).reporter.queued().errors).toHaveLength(0);

    const rolledBack = firstSession("active");
    const next = await relaunch(rolledBack.storage, { label: "v41", packageHash: "hash-41" }, ["hash-42"]);
    expect(next.reporter.queued().errors).toEqual([expect.objectContaining({ name: "AbnormalExit", label: "v42" })]);
  });
});

describe("sending: answers, backoff, caps", () => {
  it("drops items on 400 and 413 (and halves the request size after a 413)", async () => {
    for (const status of [400, 413]) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const h = harness();
      h.setResponse({ status });
      h.reporter.start({ enabled: true, sampleRate: 1 });
      h.reporter.capture({ name: "E", message: "x", isFatal: false, mechanism: "error" });
      await h.reporter.flush();
      expect(h.sent).toHaveLength(1);
      expect(h.reporter.queued()).toEqual({ sessions: [], errors: [] });
      log.mockRestore();
    }
  });

  it("keeps items on 429 until Retry-After, and on 5xx / network errors with backoff", async () => {
    const h = harness();
    h.setResponse({ status: 429, retryAfterMs: 120_000 });
    h.reporter.start({ enabled: true, sampleRate: 1 });
    await h.reporter.flush();
    expect(h.reporter.queued().sessions).toHaveLength(1);
    h.setResponse({ status: 202 });
    h.advance(60_000);
    await h.reporter.flush();
    expect(h.sent).toHaveLength(1); // not due yet
    h.advance(60_001);
    await h.reporter.flush();
    expect(h.sent).toHaveLength(2);
    expect(h.reporter.queued().sessions).toHaveLength(0);

    const n = harness();
    n.setResponse({ status: 503 });
    n.reporter.start({ enabled: true, sampleRate: 1 });
    await n.reporter.flush();
    n.setResponse({ status: 0 });
    n.advance(10_000); // backoff after the first failure: 15-30 s
    await n.reporter.flush();
    expect(n.sent).toHaveLength(1); // the item waits for its backoff
    expect(n.reporter.queued().sessions).toHaveLength(1);
    n.setResponse(() => {
      throw new Error("send failed");
    });
    n.advance(3600_000);
    await expect(n.reporter.flush()).resolves.toBeUndefined();
    expect(n.reporter.queued().sessions).toHaveLength(1);
  });

  it("caps the queues on disk (50 sessions, 20 errors, oldest dropped)", () => {
    const storage = createMemoryStorage();
    for (let i = 0; i < 60; i++) {
      const h = harness({ storage });
      h.reporter.start({ enabled: true, sampleRate: 1 });
      h.reporter.capture({ name: "E", message: `fatal ${i}`, isFatal: true, mechanism: "error" });
      h.reporter.stop();
      uninstallGlobalErrorHandler(errorUtils);
    }
    const h = harness({ storage });
    const queued = { sessions: JSON.parse(storage.data[StorageKeys.sessionQueue]), errors: JSON.parse(storage.data[StorageKeys.queue]) };
    expect(queued.sessions).toHaveLength(LIMITS.maxQueuedSessions);
    expect(queued.errors).toHaveLength(LIMITS.maxQueuedErrors);
    expect(queued.errors[queued.errors.length - 1].payload.message).toBe("fatal 59");
    expect(h).toBeTruthy();
  });

  it("splits into requests of at most 20 sessions / 10 errors and one deployment key each", async () => {
    const storage = createMemoryStorage();
    for (let i = 0; i < 25; i++) {
      const h = harness({ storage, running: { deploymentKey: i < 22 ? "dk-prod" : "dk-staging" } });
      h.reporter.start({ enabled: true, sampleRate: 1 });
      h.reporter.capture({ name: "E", message: `fatal ${i}`, isFatal: true, mechanism: "error" });
      h.reporter.stop();
      uninstallGlobalErrorHandler(errorUtils);
      h.advance(1000);
    }
    const h = harness({ storage, running: { deploymentKey: "dk-prod" } });
    h.reporter.start({ enabled: true, sampleRate: 1 });
    await h.reporter.ready();
    await h.reporter.flush();
    expect(h.sent.length).toBe(LIMITS.maxRequestsPerFlush);
    for (const body of h.sent) {
      expect(body.sessions.length).toBeLessThanOrEqual(20);
      expect(body.errors.length).toBeLessThanOrEqual(10);
      expect(JSON.stringify(body).length).toBeLessThan(LIMITS.maxRequestBytes);
    }
    // The oldest item decides the key of each request; staging items never share a request with prod ones.
    expect(h.sent.map((b) => b.deployment_key)).toEqual(["dk-prod", "dk-prod", "dk-staging"]);
    expect(h.sent[2].sessions.map((x: any) => x.label)).toEqual(["v42", "v42", "v42"]);
    h.advance(LIMITS.minFlushIntervalMs);
    await h.reporter.flush();
    expect(h.sent.length).toBe(3); // everything went out in the first flush
    expect(h.reporter.queued()).toEqual({ sessions: [], errors: [] });
  });

  it("keeps each request under 60 KB with large stacks", async () => {
    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 1 });
    const stack = ["Error: x", ...Array.from({ length: 50 }, (_, i) => `    at ${"f".repeat(150)}${i} (address at index.android.bundle:1:${i})`)].join("\n");
    for (let i = 0; i < 10; i++) h.reporter.capture({ name: "E", message: `m${i}`, stack, isFatal: false, mechanism: "error" });
    await h.reporter.flush();
    expect(h.sent.length).toBeGreaterThan(1);
    for (const body of h.sent) expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(LIMITS.maxRequestBytes);
    expect(h.sent.reduce((n, b) => n + b.errors.length, 0)).toBe(10);
  });
});

describe("settings", () => {
  it("disabled: installs nothing and deletes queued data", () => {
    const storage = createMemoryStorage({ [StorageKeys.queue]: "[]", [StorageKeys.session]: "{}", [StorageKeys.nativeCrash]: "{}" });
    const h = harness({ storage });
    h.reporter.start({ enabled: false, sampleRate: 1 });
    expect(handler).toBeUndefined();
    expect(Object.keys(storage.data)).toEqual([StorageKeys.runningPackage]);
    expect(h.reporter.isStarted).toBe(false);
  });

  it("sampling is per device and covers sessions and errors", async () => {
    expect(isSampled("device-1", 1)).toBe(true);
    expect(isSampled("device-1", 0)).toBe(false);
    const ids = Array.from({ length: 2000 }, (_, i) => `device-${i}`);
    const share = ids.filter((id) => isSampled(id, 0.25)).length / ids.length;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.3);
    expect(isSampled("device-7", 0.5)).toBe(isSampled("device-7", 0.5));

    const h = harness();
    h.reporter.start({ enabled: true, sampleRate: 0 });
    h.reporter.capture({ name: "E", message: "x", isFatal: true, mechanism: "error" });
    await h.reporter.flush();
    expect(h.sent).toHaveLength(0);
    expect(h.reporter.queued()).toEqual({ sessions: [], errors: [] });
  });

  it("a sampled device sends its sample_rate so the server can scale counts", async () => {
    const id = Array.from({ length: 100 }, (_, i) => `device-${i}`).find((x) => isSampled(x, 0.5))!;
    const h = harness({ deps: { getConfiguration: async () => ({ ...config, clientUniqueId: id }) } });
    h.reporter.start({ enabled: true, sampleRate: 0.5 });
    await h.reporter.flush();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].sample_rate).toBe(0.5);

    const full = harness();
    full.reporter.start({ enabled: true, sampleRate: 1 });
    await full.reporter.flush();
    expect(full.sent[0]).not.toHaveProperty("sample_rate");
  });

  it("uuid and trimStack", () => {
    expect(uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(trimStack(undefined)).toBeUndefined();
    const huge = "E: x\n" + "    at " + "y".repeat(20_000);
    expect(Buffer.byteLength(trimStack(huge)!)).toBeLessThanOrEqual(LIMITS.maxStackBytes);
  });
});

describe("acquisition client: SDK protocol v1 requests", () => {
  const server = new FakeServer();
  beforeAll(() => server.start());
  afterAll(() => server.stop());
  beforeEach(() => server.reset());

  it("adds the segment parameters to update_check only when set", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false } } });
    const client = new AcquisitionClient({
      serverUrl: server.url,
      deploymentKey: "dk",
      appVersion: "1.0.0",
      clientUniqueId: "device-1",
      deviceContext: { platform: "android", osVersion: "14", deviceModel: "SM-S918B", country: "sa", locale: "ar-SA", attrs: '{"plan":"pro","city":"القاهرة"}' },
    });
    await client.queryUpdateWithCurrentPackage({ appVersion: "1.0.0", label: "v3" });
    expect(server.requests[0].query).toEqual({
      deployment_key: "dk",
      app_version: "1.0.0",
      label: "v3",
      client_unique_id: "device-1",
      segment_protocol: "1",
      platform: "android",
      os_version: "14",
      device_model: "SM-S918B",
      country: "SA",
      locale: "ar-SA",
      attrs: '{"plan":"pro","city":"القاهرة"}',
    });
    expect(server.requests[0].headers["x-codepush-sdk-version"]).toBeTruthy();

    expect(deviceContextParams(undefined)).toEqual({});
    const sparse = deviceContextParams({ platform: "ios", country: "Saudi", attrs: "" });
    expect(Object.entries(sparse).filter(([, v]) => v !== undefined)).toEqual([
      ["segment_protocol", 1],
      ["platform", "ios"],
    ]);
  });

  it("reportEvents posts JSON and returns status and Retry-After without throwing", async () => {
    server.handler = (req) =>
      req.path === "/v0.1/public/codepush/report_events" ? { status: 429, json: { error: "rate_limited", retryAfter: 60 } } : undefined;
    const client = new AcquisitionClient({ serverUrl: server.url, deploymentKey: "dk", appVersion: "1.0.0" });
    // FakeServer cannot set headers per answer; check the parsing with a fetch stub too.
    expect(await client.reportEvents({ protocol: 1 })).toEqual({ status: 429, retryAfterMs: undefined });
    expect(server.requests[0]).toMatchObject({ method: "POST", body: { protocol: 1 } });
    expect(server.requests[0].headers["content-type"]).toBe("application/json");

    const stub = new AcquisitionClient(
      { serverUrl: "http://x", deploymentKey: "dk", appVersion: "1" },
      { fetch: (async () => new Response('{"error":"rate_limited"}', { status: 429, headers: { "Retry-After": "60" } })) as typeof fetch },
    );
    expect(await stub.reportEvents({})).toEqual({ status: 429, retryAfterMs: 60_000 });
    const down = new AcquisitionClient({ serverUrl: "http://127.0.0.1:1", deploymentKey: "dk", appVersion: "1" }, { timeoutMs: 2000 });
    expect(await down.reportEvents({})).toEqual({ status: 0 });
  });
});

describe("CodePush API (segments + crash reporting wired in)", () => {
  const server = new FakeServer();
  beforeAll(() => server.start());
  afterAll(() => server.stop());
  beforeEach(() => {
    server.reset();
    server.handler = (req) => {
      if (req.path === "/v0.1/public/codepush/update_check") return { json: { update_info: { is_available: false } } };
      if (req.path === "/v0.1/public/codepush/report_events") return { status: 202, json: { accepted: {}, dropped: {} } };
      return { text: "OK" };
    };
  });

  async function load(native: FakeNativeCodePush) {
    vi.resetModules();
    const mod = await import("../../src/index");
    mod.default.setUpTestDependencies(null, null, native);
    return mod.default;
  }

  function nativeConfig() {
    return {
      appVersion: "1.0.0",
      clientUniqueId: "device-1",
      deploymentKey: "staging-key",
      serverUrl: server.url,
      platform: "android",
      osVersion: "14",
      deviceModel: "Pixel 8",
      country: "EG",
      locale: "ar-EG",
    };
  }

  it("setAttributes persists through the native module and goes out with update checks", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const CodePush = await load(native);
    expect(CodePush.setAttributes({ plan: "pro", city: "Cairo" })).toEqual({ plan: "pro", city: "Cairo" });
    expect(JSON.parse(native.telemetryFiles.attributes)).toEqual({ plan: "pro", city: "Cairo" });

    const reloaded = await load(native); // next launch
    expect(reloaded.getAttributes()).toEqual({ plan: "pro", city: "Cairo" });
    await reloaded.checkForUpdate();
    expect(server.requests[0].query).toMatchObject({
      segment_protocol: "1",
      platform: "android",
      os_version: "14",
      device_model: "Pixel 8",
      country: "EG",
      locale: "ar-EG",
      attrs: '{"plan":"pro","city":"Cairo"}',
      client_unique_id: "device-1",
    });
    expect(reloaded.setSegmentAttributes).toBe(reloaded.setAttributes);
    reloaded.clearAttributes();
    await reloaded.checkForUpdate();
    expect(server.requests[1].query.attrs).toBeUndefined();
  });

  it("an old native layer without device fields still checks for updates", async () => {
    const native = new FakeNativeCodePush({ appVersion: "1.0.0", deploymentKey: "k", serverUrl: server.url });
    const CodePush = await load(native);
    await CodePush.checkForUpdate();
    const q = server.requests[0].query;
    expect(q).toEqual({ deployment_key: "k", app_version: "1.0.0", segment_protocol: "1" });
  });

  it("restartApp ends the session cleanly; the HOC option crashReporting:false turns everything off", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const CodePush = await load(native);
    CodePush.startCrashReporting();
    expect(JSON.parse(native.telemetryFiles.session).cleanExit).toBeUndefined();
    await CodePush.restartApp();
    expect(JSON.parse(native.telemetryFiles.session).cleanExit).toBe(true);
    CodePush._telemetry.reporter.stop();

    const off = new FakeNativeCodePush(nativeConfig());
    off.telemetryFiles.reportQueue = "[]";
    const CodePushOff = await load(off);
    CodePushOff({ crashReporting: false, checkFrequency: CodePushOff.CheckFrequency.MANUAL })(() => null);
    expect(off.telemetryFiles).toEqual({});
    CodePushOff.startCrashReporting(); // later calls are ignored
    expect(off.telemetryFiles).toEqual({});
  });

  it("the native CodePushCrashReporting=false setting wins and deletes what was queued", async () => {
    const native = new FakeNativeCodePush({ ...nativeConfig(), crashReporting: false });
    const CodePush = await load(native);
    CodePush.startCrashReporting();
    await new Promise((r) => setTimeout(r, 10));
    expect(native.telemetryFiles.sessionQueue).toBeUndefined();
    expect(native.telemetryFiles.session).toBeUndefined();
    expect(CodePush._telemetry.reporter.isStarted).toBe(false);
  });

  it("sends sessions to report_events with the running label", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.currentPackage = { packageHash: "h3", label: "v3", appVersion: "1.0.0", deploymentKey: "staging-key" };
    const CodePush = await load(native);
    CodePush.startCrashReporting();
    CodePush.addBreadcrumb("opened cart");
    await CodePush._telemetry.reporter.flush();
    const req = server.requests.find((r) => r.path === "/v0.1/public/codepush/report_events")!;
    expect(req.body).toMatchObject({
      protocol: 1,
      deployment_key: "staging-key",
      client_unique_id: "device-1",
      label: "v3",
      app_version: "1.0.0",
      platform: "android",
      sessions: [{ label: "v3", app_version: "1.0.0" }],
      errors: [],
    });
    CodePush._telemetry.reporter.stop();
  });
});
