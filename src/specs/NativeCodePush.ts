/**
 * Codegen spec for the CodePush native module.
 *
 * This file is read by React Native codegen (see `codegenConfig` in package.json). It produces
 * `NativeCodePushSpec` (Java, Android) and `NativeCodePushSpec` / `NativeCodePushSpecJSI`
 * (Objective-C++, iOS) for apps that build with the New Architecture. On the legacy
 * architecture, `TurboModuleRegistry.get` falls back to `NativeModules.CodePush`.
 *
 * Keep the method list in sync with:
 *  - android/src/main/java/com/microsoft/codepush/react/CodePushNativeModule.java
 *  - android/src/oldarch/java/com/microsoft/codepush/react/NativeCodePushSpec.java
 *  - ios/CodePush/CodePush.m (RCT_EXPORT_METHOD selectors must match the generated protocol)
 *
 * Constants (install modes, update states) are intentionally not part of the spec: their
 * values are fixed (see src/constants.ts) and the legacy module still exports them.
 */
import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export interface Spec extends TurboModule {
  // Configuration and metadata
  getConfiguration(): Promise<Object>;
  getUpdateMetadata(updateState: number): Promise<Object | null>;
  getNewStatusReport(): Promise<Object | null>;
  isFailedUpdate(packageHash: string): Promise<boolean>;
  isFirstRun(packageHash: string): Promise<boolean>;
  getLatestRollbackInfo(): Promise<Object | null>;
  setLatestRollbackInfo(packageHash: string): Promise<void>;

  // Update lifecycle
  downloadUpdate(updatePackage: Object, notifyProgress: boolean): Promise<Object>;
  installUpdate(updatePackage: Object, installMode: number, minimumBackgroundDuration: number): Promise<void>;
  notifyApplicationReady(): Promise<void>;
  restartApp(onlyIfUpdateIsPending: boolean): Promise<void>;
  clearPendingRestart(): Promise<void>;
  allow(): Promise<void>;
  disallow(): Promise<void>;
  clearUpdates(): void;

  // Telemetry bookkeeping
  recordStatusReported(statusReport: Object): void;
  saveStatusReportForRetry(statusReport: Object): void;

  // Crash reporting and segments (10.0.0-alpha.2). Small JSON documents kept in files under
  // <app files>/CodePushTelemetry/<key>.json. Synchronous so that a fatal JS error can be persisted
  // before the app dies. `key` must match [A-Za-z0-9_-]{1,64}; an empty value deletes the file.
  // getTelemetryValue returns "" when the file does not exist.
  getTelemetryValue(key: string): string;
  setTelemetryValue(key: string, value: string): boolean;

  // Test support only (no-op unless the native test configuration flag is set)
  downloadAndReplaceCurrentBundle(remoteBundleUrl: string): void;

  // NativeEventEmitter support ("CodePushDownloadProgress")
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export default TurboModuleRegistry.get<Spec>("CodePush");
