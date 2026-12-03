/**
 * Crash and session reporting (SDK protocol v1, POST /v0.1/public/codepush/report_events).
 *
 *  - One session per JS start (cold start, or a JS reload after a CodePush restart), recorded at
 *    start and queued on disk.
 *  - JS errors from the global handler (fatal and non-fatal) and unhandled promise rejections (Hermes,
 *    release builds), with the running label, app version and breadcrumbs. Fatal errors are written
 *    to disk synchronously before React Native's handler terminates the app.
 *  - Native crashes, detected at the next launch: the native uncaught-exception marker
 *    (nativeCrash.json), or a previous session that ended while the app was in the foreground
 *    without a clean exit ("AbnormalExit": native signal crash, out-of-memory or watchdog kill).
 *  - Sent a few seconds after start and when the app goes to the background, in batches of at most
 *    20 sessions and 10 errors (< 60 KB), with backoff; a 429 Retry-After is honoured.
 *
 * Everything is wrapped: the reporter never throws into the app.
 */
import { AppState } from "react-native";

import type { ReportEventsResult } from "../acquisition";
import log from "../logging";
import type { NativeConfiguration } from "../types";
import { BreadcrumbBuffer, MAX_BREADCRUMBS, truncate, type Breadcrumb } from "./breadcrumbs";
import { installGlobalErrorHandler, installRejectionTracker, type CapturedError, type ErrorUtilsLike, type RejectionTrackerHost } from "./errorHandler";
import { ReportQueue, utf8Length, type QueueOptions } from "./queue";
import { readJson, StorageKeys, writeJson, type TelemetryStorage } from "./storage";

export const LIMITS = {
  /** Per request (protocol: 20 sessions, 10 errors, 64 KB body). */
  sessionsPerRequest: 20,
  errorsPerRequest: 10,
  maxRequestBytes: 60 * 1024,
  /** Per error. The protocol accepts 16 KB of stack and uses the first 50 frames. */
  maxStackBytes: 8 * 1024,
  maxStackFrames: 50,
  maxName: 200,
  maxMessage: 1000,
  /** Queue caps (protocol recommendation: 50 sessions, 20 errors, drop the oldest; we drop non-fatal errors first). */
  maxQueuedSessions: 50,
  maxQueuedErrors: 20,
  /** Non-fatal errors recorded per session (duplicates are counted once). Server: 30 errors/hour. */
  maxNonFatalPerSession: 10,
  /** Requests per flush (server: 60 requests/hour per device). */
  maxRequestsPerFlush: 3,
  /** Delay of the first flush after start, and minimum spacing of background flushes. */
  startFlushDelayMs: 5000,
  minFlushIntervalMs: 30 * 1000,
};

export interface SessionEvent {
  id: string;
  started_at: string;
  label: string;
  app_version: string;
  /** Internal: grouped into requests by deployment key; removed before sending. */
  deployment_key?: string;
}

export interface ErrorEvent {
  id: string;
  session_id?: string;
  time: string;
  fatal: boolean;
  kind: "js" | "native";
  name: string;
  message: string;
  stack?: string;
  label: string;
  app_version: string;
  breadcrumbs?: Breadcrumb[];
  /** Internal, see SessionEvent. */
  deployment_key?: string;
}

/** What the session marker file holds (the running session, read at the next launch). */
export interface SessionMarker {
  id: string;
  startedAt: number;
  label: string;
  appVersion: string;
  packageHash: string;
  deploymentKey: string;
  /** The app was in the foreground at the last write. */
  foreground: boolean;
  /** A fatal JS error was recorded (already queued). */
  crashed?: boolean;
  /** The session ended on purpose (CodePush restart). */
  cleanExit?: boolean;
  breadcrumbs?: Breadcrumb[];
  updatedAt: number;
}

export interface NativeCrashMarker {
  type?: string;
  message?: string;
  stack?: string;
  time?: number;
  platform?: string;
}

export interface RunningPackage {
  label: string;
  appVersion: string;
  packageHash: string;
  deploymentKey: string;
}

export interface CrashReportingSettings {
  enabled: boolean;
  /** 0..1, per device (deterministic from clientUniqueId); applies to sessions and errors alike. */
  sampleRate: number;
}

export interface ReporterDeps {
  storage: TelemetryStorage;
  breadcrumbs: BreadcrumbBuffer;
  /** Native configuration (server URL, deployment key, client id, device context). */
  getConfiguration: () => Promise<NativeConfiguration>;
  /** The package running now, read synchronously (label "" = the binary's bundle). */
  getRunningPackage: () => RunningPackage | null;
  /** Whether a package hash was rolled back (failed install). */
  isFailedUpdate: (packageHash: string) => Promise<boolean>;
  /** Sends one report_events body. */
  send: (config: NativeConfiguration, body: Record<string, unknown>) => Promise<ReportEventsResult>;
  sdkVersion: string;
  now?: () => number;
  random?: () => number;
  errorUtils?: ErrorUtilsLike;
  rejectionHost?: RejectionTrackerHost | null;
  appState?: { currentState?: string | null; addEventListener(type: "change", listener: (state: string) => void): { remove(): void } };
  setTimeout?: (fn: () => void, ms: number) => unknown;
  queueOptions?: Partial<QueueOptions>;
}

export class CrashReporter {
  private readonly storage: TelemetryStorage;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sessions: ReportQueue<SessionEvent>;
  private readonly errors: ReportQueue<ErrorEvent>;
  private settings: CrashReportingSettings = { enabled: true, sampleRate: 1 };
  private started = false;
  private marker?: SessionMarker;
  private running: RunningPackage = { label: "", appVersion: "", packageHash: "", deploymentKey: "" };
  private nonFatalCount = 0;
  private readonly seenNonFatal = new Set<string>();
  private lastFlushAt = 0;
  private flushing?: Promise<void>;
  private markerWriteScheduled = false;
  private requestBatchBytes = LIMITS.maxRequestBytes;
  private appStateSubscription?: { remove(): void };
  /** Previous session data read at start, evaluated asynchronously. */
  private pendingPrevious?: { marker: SessionMarker | null; nativeCrash: NativeCrashMarker | null };
  private previousEvaluated?: Promise<void>;

  constructor(private readonly deps: ReporterDeps) {
    this.storage = deps.storage;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.sessions = new ReportQueue<SessionEvent>(
      this.storage,
      { maxItems: LIMITS.maxQueuedSessions, ...deps.queueOptions },
      this.now,
      this.random,
      StorageKeys.sessionQueue,
    );
    this.errors = new ReportQueue<ErrorEvent>(
      this.storage,
      {
        maxItems: LIMITS.maxQueuedErrors,
        maxItemBytes: 24 * 1024,
        // A full queue drops non-fatal errors before fatal ones (oldest first).
        priority: (e) => ((e as ErrorEvent).fatal ? 1 : 0),
        ...deps.queueOptions,
      },
      this.now,
      this.random,
      StorageKeys.queue,
    );
  }

  get isStarted(): boolean {
    return this.started;
  }

  get currentSessionId(): string | undefined {
    return this.marker?.id;
  }

  /** Queued items (tests / diagnostics). */
  queued(): { sessions: SessionEvent[]; errors: ErrorEvent[] } {
    return { sessions: this.sessions.items().map((i) => i.payload), errors: this.errors.items().map((i) => i.payload) };
  }

  /**
   * Starts reporting for this JS runtime (once). The synchronous part (session marker, error
   * handlers) runs before this returns, so errors thrown right after are captured.
   */
  start(settings: CrashReportingSettings): void {
    if (this.started) return;
    try {
      this.settings = { enabled: settings.enabled, sampleRate: clampRate(settings.sampleRate) };
      if (!this.settings.enabled) {
        this.discardAll();
        return;
      }
      this.started = true;

      this.running = this.readRunningPackage();
      const previous = readJson<SessionMarker | null>(this.storage, StorageKeys.session, null);
      const nativeCrash = readJson<NativeCrashMarker | null>(this.storage, StorageKeys.nativeCrash, null);
      this.storage.set(StorageKeys.nativeCrash, "");
      this.pendingPrevious = { marker: isMarker(previous) ? previous : null, nativeCrash: nativeCrash && typeof nativeCrash === "object" ? nativeCrash : null };

      const startedAt = this.now();
      this.marker = {
        id: uuid(this.random),
        startedAt,
        label: this.running.label,
        appVersion: this.running.appVersion,
        packageHash: this.running.packageHash,
        deploymentKey: this.running.deploymentKey,
        foreground: isForeground(this.appState()?.currentState),
        updatedAt: startedAt,
      };
      this.deps.breadcrumbs.onChange(() => this.scheduleMarkerWrite());
      this.writeMarker();
      this.sessions.enqueue({
        id: this.marker.id,
        started_at: new Date(startedAt).toISOString(),
        label: this.running.label,
        app_version: this.running.appVersion,
        deployment_key: this.running.deploymentKey || undefined,
      });

      installGlobalErrorHandler((e) => this.capture(e), this.deps.errorUtils);
      if (!isDev() && this.deps.rejectionHost !== null) {
        installRejectionTracker((e) => this.capture(e), this.deps.rejectionHost);
      }

      const appState = this.appState();
      if (appState) {
        this.appStateSubscription = appState.addEventListener("change", (state) => this.onAppStateChange(state));
      }

      this.previousEvaluated = this.evaluatePrevious().catch(() => {});
      const schedule = this.deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      schedule(() => {
        void this.flush();
      }, LIMITS.startFlushDelayMs);
    } catch (e) {
      log(`Crash reporting could not start: ${(e as Error)?.message ?? e}`);
    }
  }

  setSampleRate(rate: number): void {
    this.settings.sampleRate = clampRate(rate);
  }

  /** Stops listening (tests). Queued data stays on disk. */
  stop(): void {
    this.appStateSubscription?.remove();
    this.appStateSubscription = undefined;
    this.started = false;
  }

  /** Records a JS error. Fatal errors are persisted synchronously. Never throws. */
  capture(error: CapturedError): void {
    try {
      if (!this.started || !this.marker) return;
      if (!error.isFatal) {
        const key = `${error.name}:${error.message}`;
        if (this.seenNonFatal.has(key) || this.nonFatalCount >= LIMITS.maxNonFatalPerSession) return;
        this.seenNonFatal.add(key);
        this.nonFatalCount++;
      }
      const event: ErrorEvent = {
        id: uuid(this.random),
        session_id: this.marker.id,
        time: new Date(this.now()).toISOString(),
        fatal: error.isFatal,
        kind: "js",
        name: truncate(error.name || "Error", LIMITS.maxName),
        message: truncate(error.message ?? "", LIMITS.maxMessage),
        stack: trimStack(error.stack),
        label: this.marker.label,
        app_version: this.marker.appVersion,
        breadcrumbs: this.deps.breadcrumbs.list(),
        deployment_key: this.marker.deploymentKey || undefined,
      };
      if (error.isFatal) {
        // Mark the session first: if the app dies while writing the queue, the next launch still
        // knows the session crashed (and does not report it again as an abnormal exit).
        this.marker.crashed = true;
        this.writeMarker();
      }
      this.errors.enqueue(event);
      if (!error.isFatal) {
        this.deps.breadcrumbs.add(`${event.name}: ${truncate(event.message, 200)}`, error.mechanism === "unhandled_rejection" ? "unhandled_rejection" : "error");
      }
    } catch {
      // never throw from the error handler
    }
  }

  /** Called before CodePush restarts the JS runtime: the session ends cleanly. */
  markCleanExit(): void {
    try {
      if (!this.marker) return;
      this.marker.cleanExit = true;
      this.writeMarker();
    } catch {
      // ignore
    }
  }

  /** Sends what is due. Never throws; concurrent calls share one flush. */
  flush(): Promise<void> {
    if (!this.started) return Promise.resolve();
    if (!this.flushing) {
      this.flushing = this.flushInternal()
        .catch(() => {})
        .finally(() => {
          this.flushing = undefined;
        });
    }
    return this.flushing;
  }

  /** Waits for the evaluation of the previous session (tests). */
  async ready(): Promise<void> {
    await this.previousEvaluated;
  }

  // ------------------------------------------------------------------------------------------

  private appState() {
    return this.deps.appState ?? (AppState as unknown as ReporterDeps["appState"]);
  }

  private readRunningPackage(): RunningPackage {
    try {
      const running = this.deps.getRunningPackage();
      if (running) {
        return {
          label: String(running.label ?? ""),
          appVersion: String(running.appVersion ?? ""),
          packageHash: String(running.packageHash ?? ""),
          deploymentKey: String(running.deploymentKey ?? ""),
        };
      }
    } catch {
      // fall through
    }
    return { label: "", appVersion: "", packageHash: "", deploymentKey: "" };
  }

  private onAppStateChange(state: string): void {
    try {
      if (!this.marker) return;
      this.marker.foreground = isForeground(state);
      this.marker.cleanExit = false; // still alive
      this.writeMarker();
      if (state === "background" && this.now() - this.lastFlushAt >= LIMITS.minFlushIntervalMs) {
        void this.flush();
      }
    } catch {
      // ignore
    }
  }

  private scheduleMarkerWrite(): void {
    if (this.markerWriteScheduled) return;
    this.markerWriteScheduled = true;
    const schedule = this.deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    schedule(() => {
      this.markerWriteScheduled = false;
      this.writeMarker();
    }, 1000);
  }

  private writeMarker(): void {
    if (!this.marker) return;
    this.marker.updatedAt = this.now();
    this.marker.breadcrumbs = this.deps.breadcrumbs.list();
    writeJson(this.storage, StorageKeys.session, this.marker);
  }

  /** Turns the previous session's ending into a native error report when it did not end cleanly. */
  private async evaluatePrevious(): Promise<void> {
    const pending = this.pendingPrevious;
    this.pendingPrevious = undefined;
    if (!pending) return;
    const { marker: prev, nativeCrash } = pending;
    if (!prev) {
      // No session marker (first launch with this SDK, or data cleared): only a native marker can be reported.
      if (nativeCrash) this.enqueueNative(null, nativeCrash);
      return;
    }
    if (prev.crashed) return; // the fatal JS error is already queued
    if (nativeCrash) {
      this.enqueueNative(prev, nativeCrash);
      return;
    }
    if (prev.cleanExit || !prev.foreground) return;
    // The app was in the foreground and the process died without a JS error: a native crash, an
    // out-of-memory or watchdog kill. Not when a newly installed update replaced the package
    // (native restart on resume) and the previous package was not rolled back.
    if (prev.packageHash !== this.running.packageHash) {
      let rolledBack = false;
      try {
        rolledBack = !!prev.packageHash && (await this.deps.isFailedUpdate(prev.packageHash));
      } catch {
        rolledBack = false;
      }
      if (!rolledBack) return;
    }
    this.enqueueNative(prev, {
      type: "AbnormalExit",
      message: "The previous session ended while the app was in the foreground (native crash, out-of-memory or watchdog termination).",
      time: prev.updatedAt,
    });
  }

  private enqueueNative(prev: SessionMarker | null, crash: NativeCrashMarker): void {
    const time = typeof crash.time === "number" && crash.time > 0 ? crash.time : (prev?.updatedAt ?? this.now());
    this.errors.enqueue({
      id: uuid(this.random),
      session_id: prev?.id,
      time: new Date(time).toISOString(),
      fatal: true,
      kind: "native",
      name: truncate(String(crash.type || "NativeCrash"), LIMITS.maxName),
      message: truncate(String(crash.message ?? ""), LIMITS.maxMessage),
      stack: crash.stack ? trimStack(String(crash.stack)) : undefined,
      label: prev ? prev.label : this.running.label,
      app_version: prev ? prev.appVersion : this.running.appVersion,
      breadcrumbs: prev?.breadcrumbs?.slice(-MAX_BREADCRUMBS),
      deployment_key: (prev ? prev.deploymentKey : this.running.deploymentKey) || undefined,
    });
  }

  private discardAll(): void {
    for (const key of [StorageKeys.queue, StorageKeys.sessionQueue, StorageKeys.session, StorageKeys.nativeCrash]) {
      this.storage.set(key, "");
    }
  }

  private async flushInternal(): Promise<void> {
    await this.previousEvaluated;
    this.lastFlushAt = this.now();
    const config = await this.deps.getConfiguration();
    if (!config || !config.serverUrl) return;
    if (!isSampled(config.clientUniqueId, this.settings.sampleRate)) {
      // Not in the sample: nothing from this device is sent (sessions and errors alike, so the
      // crash-free ratio stays unbiased).
      this.sessions.clear();
      this.errors.clear();
      return;
    }

    for (let request = 0; request < LIMITS.maxRequestsPerFlush; request++) {
      const sessions = this.sessions.due();
      const errors = this.errors.due();
      if (!sessions.length && !errors.length) return;

      // One deployment key per request: take the key of the oldest item.
      const fallbackKey = config.deploymentKey ?? "";
      const keyOf = (p: { deployment_key?: string }) => p.deployment_key || fallbackKey;
      const first = [...sessions, ...errors].sort((a, b) => a.createdAt - b.createdAt)[0];
      const deploymentKey = keyOf(first.payload);
      if (!deploymentKey) return;

      const batchSessions = sessions.filter((i) => keyOf(i.payload) === deploymentKey).slice(0, LIMITS.sessionsPerRequest);
      const batchErrors = errors.filter((i) => keyOf(i.payload) === deploymentKey).slice(0, LIMITS.errorsPerRequest);

      const body: Record<string, unknown> = {
        protocol: 1,
        deployment_key: deploymentKey,
        client_unique_id: config.clientUniqueId,
        app_version: this.running.appVersion || config.appVersion,
        label: this.running.label,
        platform: config.platform,
        os_version: config.osVersion,
        device_model: config.deviceModel,
        sdk_version: this.deps.sdkVersion,
        sessions: [] as unknown[],
        errors: [] as unknown[],
      };
      // The server scales counts by 1 / sample_rate (protocol v1); 1 is the default and is not sent.
      if (this.settings.sampleRate < 1) body.sample_rate = this.settings.sampleRate;
      const sentSessions: string[] = [];
      const sentErrors: string[] = [];
      let size = utf8Length(JSON.stringify(body));
      for (const item of batchSessions) {
        const event = stripInternal(item.payload);
        const bytes = utf8Length(JSON.stringify(event)) + 1;
        if (size + bytes > this.requestBatchBytes) break;
        (body.sessions as unknown[]).push(event);
        sentSessions.push(item.id);
        size += bytes;
      }
      for (const item of batchErrors) {
        const event = stripInternal(item.payload);
        const bytes = utf8Length(JSON.stringify(event)) + 1;
        if (size + bytes > this.requestBatchBytes) {
          if (sentErrors.length === 0 && sentSessions.length === 0) {
            // A single error larger than a request (should not happen with the caps): drop it.
            this.errors.ack(new Set([item.id]));
          }
          break;
        }
        (body.errors as unknown[]).push(event);
        sentErrors.push(item.id);
        size += bytes;
      }
      if (!sentSessions.length && !sentErrors.length) return;

      let result: ReportEventsResult;
      try {
        result = await this.deps.send(config, body);
      } catch {
        result = { status: 0 };
      }
      const sessionIds = new Set(sentSessions);
      const errorIds = new Set(sentErrors);
      if ((result.status >= 200 && result.status < 300) || result.status === 400 || result.status === 413) {
        // 2xx: received. 400: never retry. 413: drop, and send smaller requests from now on.
        this.sessions.ack(sessionIds);
        this.errors.ack(errorIds);
        if (result.status === 413) this.requestBatchBytes = Math.max(8 * 1024, Math.floor(this.requestBatchBytes / 2));
        if (result.status === 400) log("The CodePush server refused a crash report (400); it was dropped.");
        continue;
      }
      // 429: retry after Retry-After. Other statuses / network errors: keep, retry later with backoff.
      const retryAfterMs = result.status === 429 ? (result.retryAfterMs ?? 60_000) : undefined;
      this.sessions.retry(sessionIds, retryAfterMs);
      this.errors.retry(errorIds, retryAfterMs);
      return;
    }
  }
}

// ----------------------------------------------------------------------------------------------

function isMarker(value: unknown): value is SessionMarker {
  return !!value && typeof value === "object" && typeof (value as SessionMarker).id === "string" && typeof (value as SessionMarker).startedAt === "number";
}

function isForeground(state: string | null | undefined): boolean {
  return state === "active";
}

function clampRate(rate: number | undefined): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return 1;
  return Math.min(1, Math.max(0, rate));
}

function isDev(): boolean {
  return typeof __DEV__ !== "undefined" && !!__DEV__;
}

declare const __DEV__: boolean | undefined;

function stripInternal<T extends { deployment_key?: string; app_version?: string }>(event: T): Omit<T, "deployment_key"> {
  const copy = { ...event };
  delete copy.deployment_key;
  // Unknown app version: let the server use the request's top-level value.
  if (copy.app_version === "") delete copy.app_version;
  return copy;
}

/** Keeps the first `maxStackFrames` lines and at most `maxStackBytes`. */
export function trimStack(stack?: string): string | undefined {
  if (typeof stack !== "string" || !stack) return undefined;
  let lines = stack.split("\n");
  // The first line is "Name: message"; frames follow.
  if (lines.length > LIMITS.maxStackFrames + 1) lines = lines.slice(0, LIMITS.maxStackFrames + 1);
  let out = lines.join("\n");
  while (utf8Length(out) > LIMITS.maxStackBytes && lines.length > 1) {
    lines = lines.slice(0, Math.max(1, Math.floor(lines.length * 0.8)));
    out = lines.join("\n");
  }
  if (utf8Length(out) > LIMITS.maxStackBytes) out = out.slice(0, LIMITS.maxStackBytes / 4);
  return out;
}

/** Random RFC 4122 v4-style id (not a device identifier: new for every session/error). */
export function uuid(random: () => number = Math.random): string {
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join("");
  const variant = ((Math.floor(random() * 4) + 8) as number).toString(16);
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
}

/**
 * Per-device sampling: FNV-1a hash of the clientUniqueId mapped to [0, 1). The same device is
 * always in or out for a given rate, so its sessions and errors are sampled together.
 */
export function isSampled(clientUniqueId: string | undefined, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  if (!clientUniqueId) return true;
  let h = 0x811c9dc5;
  const s = `${clientUniqueId}:crash-sampling`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 0x100000000 < rate;
}
