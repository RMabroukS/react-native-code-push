import type { Spec } from "../../src/specs/NativeCodePush";
import { __emitDeviceEvent } from "../mocks/react-native";

type Pkg = Record<string, unknown> & { packageHash: string; label?: string };

/**
 * In-memory stand-in for the native CodePush module (implements the codegen Spec). It mimics the
 * state machine of the iOS/Android implementations closely enough to drive the JS layer:
 * current/previous package, pending update, failed hashes, status reports.
 */
export class FakeNativeCodePush implements Spec {
  config: Record<string, unknown>;
  currentPackage: Pkg | null = null;
  previousPackage: Pkg | null = null;
  pendingHash: string | null = null;
  failedHashes = new Set<string>();
  rollbackInfo: Record<string, unknown> | null = null;
  statusReports: Record<string, unknown>[] = [];
  recorded: Record<string, unknown>[] = [];
  savedForRetry: Record<string, unknown>[] = [];
  restarts: boolean[] = [];
  downloads: Pkg[] = [];
  installs: { pkg: Pkg; installMode: number; minimumBackgroundDuration: number }[] = [];
  /** Called by downloadUpdate; defaults to fetching the URL (so tests exercise the server). */
  downloader: (url: string) => Promise<Uint8Array> = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
  lastDownloadBytes: Uint8Array | null = null;
  allowed = true;
  /** CodePushTelemetry/<key>.json files. */
  telemetryFiles: Record<string, string> = {};

  constructor(config: Record<string, unknown>) {
    this.config = config;
  }

  async getConfiguration() {
    return { ...this.config };
  }
  async getUpdateMetadata(updateState: number) {
    if (!this.currentPackage) return null;
    const isPending = this.pendingHash === this.currentPackage.packageHash;
    if (updateState === 1 /* PENDING */ && !isPending) return null;
    if (updateState === 0 /* RUNNING */ && isPending) return this.previousPackage ? { ...this.previousPackage } : null;
    return { ...this.currentPackage, isPending };
  }
  async getNewStatusReport() {
    return this.statusReports.shift() ?? null;
  }
  async isFailedUpdate(packageHash: string) {
    return this.failedHashes.has(packageHash);
  }
  async isFirstRun(_packageHash: string) {
    return false;
  }
  async getLatestRollbackInfo() {
    return this.rollbackInfo;
  }
  async setLatestRollbackInfo(packageHash: string) {
    this.rollbackInfo = { packageHash, time: Date.now(), count: 1 };
  }
  async downloadUpdate(updatePackage: Object, notifyProgress: boolean) {
    const pkg = updatePackage as Pkg;
    for (const [k, v] of Object.entries(pkg)) {
      if (typeof v === "function") throw new Error(`function field "${k}" sent to native`);
    }
    const bytes = await this.downloader(String(pkg.downloadUrl));
    this.lastDownloadBytes = bytes;
    if (notifyProgress) {
      __emitDeviceEvent("CodePushDownloadProgress", { totalBytes: bytes.length, receivedBytes: Math.floor(bytes.length / 2) });
      __emitDeviceEvent("CodePushDownloadProgress", { totalBytes: bytes.length, receivedBytes: bytes.length });
    }
    this.downloads.push(pkg);
    return { ...pkg };
  }
  async installUpdate(updatePackage: Object, installMode: number, minimumBackgroundDuration: number) {
    const pkg = updatePackage as Pkg;
    for (const [k, v] of Object.entries(pkg)) {
      if (typeof v === "function") throw new Error(`function field "${k}" sent to native`);
    }
    this.previousPackage = this.currentPackage;
    this.currentPackage = { ...pkg };
    this.pendingHash = pkg.packageHash;
    this.installs.push({ pkg, installMode, minimumBackgroundDuration });
  }
  async notifyApplicationReady() {
    this.pendingHash = null;
  }
  async restartApp(onlyIfUpdateIsPending: boolean) {
    this.restarts.push(onlyIfUpdateIsPending);
  }
  async clearPendingRestart() {}
  async allow() {
    this.allowed = true;
  }
  async disallow() {
    this.allowed = false;
  }
  clearUpdates() {
    this.currentPackage = null;
    this.previousPackage = null;
    this.pendingHash = null;
  }
  recordStatusReported(statusReport: Object) {
    this.recorded.push(statusReport as Record<string, unknown>);
  }
  saveStatusReportForRetry(statusReport: Object) {
    this.savedForRetry.push(statusReport as Record<string, unknown>);
  }
  getTelemetryValue(key: string): string {
    if (key === "runningPackage") {
      const running = this.currentPackage && this.pendingHash === this.currentPackage.packageHash ? this.previousPackage : this.currentPackage;
      return JSON.stringify({
        appVersion: this.config.appVersion ?? "",
        label: running?.label ?? "",
        packageHash: running?.packageHash ?? "",
        deploymentKey: (running?.deploymentKey as string) ?? "",
      });
    }
    return this.telemetryFiles[key] ?? "";
  }
  setTelemetryValue(key: string, value: string): boolean {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) return false;
    if (value) this.telemetryFiles[key] = value;
    else delete this.telemetryFiles[key];
    return true;
  }
  downloadAndReplaceCurrentBundle(_remoteBundleUrl: string) {}
  addListener(_eventName: string) {}
  removeListeners(_count: number) {}
}
