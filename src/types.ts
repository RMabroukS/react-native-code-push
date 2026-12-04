import type { StoreUpdateRequirement } from "./acquisition";
import type { CheckFrequency, DeploymentStatus, InstallMode, SyncStatus } from "./constants";

export type { StoreUpdateRequirement };

export type DownloadProgressCallback = (progress: DownloadProgress) => void;
export type SyncStatusChangedCallback = (status: SyncStatus) => void;
export type HandleBinaryVersionMismatchCallback = (update: RemotePackage) => void;

export interface CodePushOptions extends SyncOptions {
  /** When to check for updates (default: CheckFrequency.ON_APP_START). */
  checkFrequency?: CheckFrequency;
  /**
   * Crash and session reporting to the configured CodePush server (default: true; release builds
   * only). `false` turns it off and deletes queued reports. The native key CodePushCrashReporting
   * = false (Info.plist / strings.xml) turns it off as well and wins over this option.
   */
  crashReporting?: boolean;
  /**
   * Fraction of devices (0..1) that send crash and session reports (default 1, or
   * CodePushCrashSampleRate). Chosen per device, so a device sends all or nothing.
   */
  sampleRate?: number;
}

/** Custom segment attribute values (codePush.setAttributes). */
export type SegmentAttributeValue = string | number | boolean;
export type SegmentAttributes = Record<string, SegmentAttributeValue>;

/** Crash reporting settings (codePush.startCrashReporting / the codePush() options). */
export interface CrashReportingOptions {
  /** Default true. */
  enabled?: boolean;
  /** 0..1, default 1. */
  sampleRate?: number;
}

export interface DownloadProgress {
  /** The total number of bytes expected to be received for this update. */
  totalBytes: number;
  /** The number of bytes downloaded thus far. */
  receivedBytes: number;
}

export interface Package {
  /** The app binary version that this update is dependent on. */
  appVersion: string;
  /** The deployment key that was used to originally download this update. */
  deploymentKey: string;
  /** The description of the update (same value as specified when the release was made). */
  description: string;
  /** Indicates whether this update has been previously installed but was rolled back. */
  failedInstall: boolean;
  /** Indicates whether this is the first time the update has been run after being installed. */
  isFirstRun: boolean;
  /** Indicates whether the update is considered mandatory. */
  isMandatory: boolean;
  /** Indicates whether this update is in a "pending" state (installed, not yet applied). */
  isPending: boolean;
  /** The internal label automatically given to the update by the server (e.g. "v5"). */
  label: string;
  /** The SHA hash value of the update. */
  packageHash: string;
  /** The size of the code contained within the update, in bytes. */
  packageSize: number;
}

export interface LocalPackage extends Package {
  /**
   * Installs the update by saving it to the location on disk where the runtime expects to find
   * the latest version of the app.
   */
  install(installMode?: InstallMode, minimumBackgroundDuration?: number): Promise<void>;
}

export interface RemotePackage extends Package {
  /** Downloads the available update from the server. */
  download(downloadProgressCallback?: DownloadProgressCallback): Promise<LocalPackage>;
  /** The URL at which the package is available for download. */
  downloadUrl: string;
  /**
   * 10.0.0-alpha.3: true when this binary is below the deployment's minimum supported version
   * (the user should update from the store). False when no minimum is set.
   */
  storeUpdateRequired?: boolean;
  /** 10.0.0-alpha.3: the deployment's minimum supported version, or null when none is set. */
  storeUpdate?: StoreUpdateRequirement | null;
}

/** Texts and behaviour of the built-in "update from the store" prompt (sync option storeUpdatePrompt). */
export interface StoreUpdatePrompt {
  /** Default "Update required". */
  title?: string;
  /**
   * Default: the message the app's admins set on the server, else "This version of the app is no
   * longer supported. Please update to the latest version.". Setting it here wins over both.
   */
  message?: string;
  /** Opens the store page. Default "Update". */
  updateButtonLabel?: string;
  /** Shown only with allowLater. Default "Later". */
  laterButtonLabel?: string;
  /** Adds a "Later" button that closes the prompt (default false: the only button opens the store). */
  allowLater?: boolean;
}

export interface SyncOptions {
  /** Overrides the deployment key configured natively (Info.plist / strings.xml). */
  deploymentKey?: string;
  /** Install mode for optional updates (default: InstallMode.ON_NEXT_RESTART). */
  installMode?: InstallMode;
  /** Install mode for mandatory updates (default: InstallMode.IMMEDIATE). */
  mandatoryInstallMode?: InstallMode;
  /** Minimum seconds in the background before an ON_NEXT_RESUME/SUSPEND update is applied. */
  minimumBackgroundDuration?: number;
  /** Shows a confirmation dialog before downloading an update (true = default texts). */
  updateDialog?: UpdateDialog | true;
  /** Allows retrying a previously rolled back update. */
  rollbackRetryOptions?: RollbackRetryOptions;
  /** Ignore updates that were rolled back before (default: true). */
  ignoreFailedUpdates?: boolean;
  /**
   * 10.0.0-alpha.3: when this binary is below the deployment's minimum supported version, show a
   * prompt that opens the store page instead of installing an OTA update (true = default English
   * texts). sync then resolves SyncStatus.STORE_UPDATE_REQUIRED. Default: off (sync behaves as before).
   */
  storeUpdatePrompt?: StoreUpdatePrompt | boolean;
}

export interface UpdateDialog {
  appendReleaseDescription?: boolean;
  descriptionPrefix?: string;
  mandatoryContinueButtonLabel?: string;
  mandatoryUpdateMessage?: string;
  optionalIgnoreButtonLabel?: string;
  optionalInstallButtonLabel?: string;
  optionalUpdateMessage?: string;
  title?: string;
}

export interface RollbackRetryOptions {
  /** Hours to wait before retrying a rolled back update (default 24). */
  delayInHours?: number;
  /** Maximum number of retry attempts (default 1). */
  maxRetryAttempts?: number;
}

export interface StatusReport {
  /** Whether the deployment succeeded or failed. */
  status: DeploymentStatus;
  /** The version of the app that was deployed (for a native app upgrade). */
  appVersion?: string;
  /** Details of the package that was deployed (or attempted to). */
  package?: Package;
  /** Deployment key used when deploying the previous package. */
  previousDeploymentKey?: string;
  /** The label (v#) of the package that was upgraded from. */
  previousLabelOrAppVersion?: string;
}

/** Configuration returned by the native module (getConfiguration). */
export interface NativeConfiguration {
  appVersion: string;
  clientUniqueId?: string;
  deploymentKey?: string;
  serverUrl?: string | null;
  /** Hash of the JS bundle + assets shipped inside the binary (when available). */
  packageHash?: string;
  buildVersion?: string;
  /** "ios" | "android" (10.0.0-alpha.2 native layer). */
  platform?: string;
  /** OS version (Android Build.VERSION.RELEASE, iOS systemVersion). */
  osVersion?: string;
  /** Hardware model (Android Build.MODEL, iOS utsname machine, e.g. "iPhone15,2"). */
  deviceModel?: string;
  /** BCP 47 tag of the device locale. */
  locale?: string;
  /** Region of the device locale settings (ISO 3166-1 alpha-2), not a geolocation. */
  country?: string;
  /** CodePushCrashReporting (Info.plist / strings.xml), when set. */
  crashReporting?: boolean;
  /** CodePushCrashSampleRate (Info.plist / strings.xml), when set. */
  crashSampleRate?: number;
}
