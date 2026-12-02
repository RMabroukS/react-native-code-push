/**
 * Segments and crash reporting facade used by CodePush.ts: one instance per JS runtime.
 */
import type { DeviceContext, ReportEventsResult } from "../acquisition";
import log from "../logging";
import type { NativeCodePush } from "../native";
import type { CrashReportingOptions, NativeConfiguration } from "../types";
import { AttributeStore, encodeAttributes, type Attributes, type AttributeValue } from "./attributes";
import { BreadcrumbBuffer } from "./breadcrumbs";
import { CrashReporter, type ReporterDeps, type RunningPackage } from "./reporter";
import { createNativeStorage, readJson, StorageKeys, type TelemetryStorage } from "./storage";

export interface TelemetryDeps {
  getNative: () => NativeCodePush | null;
  getConfiguration: () => Promise<NativeConfiguration>;
  send: (config: NativeConfiguration, body: Record<string, unknown>) => Promise<ReportEventsResult>;
  sdkVersion: string;
  /** Overrides for tests. */
  storage?: TelemetryStorage;
  reporter?: Partial<ReporterDeps>;
}

export class Telemetry {
  readonly storage: TelemetryStorage;
  readonly attributes: AttributeStore;
  readonly breadcrumbs = new BreadcrumbBuffer();
  readonly reporter: CrashReporter;
  private startRequested = false;
  private devNoticeShown = false;

  constructor(private readonly deps: TelemetryDeps) {
    this.storage = deps.storage ?? createNativeStorage(deps.getNative);
    this.attributes = new AttributeStore(this.storage);
    this.reporter = new CrashReporter({
      storage: this.storage,
      breadcrumbs: this.breadcrumbs,
      getConfiguration: deps.getConfiguration,
      getRunningPackage: () => this.readRunningPackage(),
      isFailedUpdate: async (hash) => {
        const native = deps.getNative();
        return native ? await native.isFailedUpdate(hash) : false;
      },
      send: deps.send,
      sdkVersion: deps.sdkVersion,
      ...deps.reporter,
    });
  }

  /**
   * Starts crash and session reporting once per JS runtime (later calls are ignored). Off in
   * development builds. The native CodePushCrashReporting = false setting, read asynchronously,
   * stops it again and deletes what was queued.
   */
  startCrashReporting(options: CrashReportingOptions = {}): void {
    try {
      if (this.startRequested) return;
      if (isDev()) {
        if (!this.devNoticeShown) {
          this.devNoticeShown = true;
          log("Crash reporting is off in development builds.");
        }
        return;
      }
      this.startRequested = true;
      const jsEnabled = options.enabled !== false;
      this.reporter.start({ enabled: jsEnabled, sampleRate: options.sampleRate ?? 1 });
      if (!jsEnabled) return;
      // Native settings (Info.plist / strings.xml) are known asynchronously.
      this.deps
        .getConfiguration()
        .then((config) => {
          if (config && config.crashReporting === false) {
            this.reporter.stop();
            this.reporter.start({ enabled: false, sampleRate: 0 }); // deletes queued data
            return;
          }
          if (options.sampleRate === undefined && typeof config?.crashSampleRate === "number") {
            this.reporter.setSampleRate(config.crashSampleRate);
          }
        })
        .catch(() => {});
    } catch {
      // never throw
    }
  }

  addBreadcrumb(message: string, category?: string): void {
    this.breadcrumbs.add(message, category);
  }

  /** SDK events (sync status, download, install, restart). */
  event(message: string): void {
    this.breadcrumbs.add(message, "codepush");
  }

  beforeRestart(): void {
    this.event("Restarting the app");
    this.reporter.markCleanExit();
  }

  setAttributes(attributes: Record<string, AttributeValue | null | undefined>): Attributes {
    return this.attributes.set(attributes);
  }

  getAttributes(): Attributes {
    return this.attributes.get();
  }

  clearAttributes(): void {
    this.attributes.clear();
  }

  /** Update-check parameters (SDK protocol v1). */
  deviceContext(config: NativeConfiguration): DeviceContext {
    let attrs: string | undefined;
    try {
      attrs = encodeAttributes(this.attributes.get());
    } catch {
      attrs = undefined;
    }
    return {
      platform: config.platform,
      osVersion: config.osVersion,
      deviceModel: config.deviceModel,
      country: config.country,
      locale: config.locale,
      attrs,
    };
  }

  private readRunningPackage(): RunningPackage | null {
    const running = readJson<Partial<RunningPackage> | null>(this.storage, StorageKeys.runningPackage, null);
    if (!running || typeof running !== "object") return null;
    return {
      label: String(running.label ?? ""),
      appVersion: String(running.appVersion ?? ""),
      packageHash: String(running.packageHash ?? ""),
      deploymentKey: String(running.deploymentKey ?? ""),
    };
  }
}

declare const __DEV__: boolean | undefined;

function isDev(): boolean {
  return typeof __DEV__ !== "undefined" && !!__DEV__;
}

export type { Attributes, AttributeValue } from "./attributes";
export type { Breadcrumb } from "./breadcrumbs";
