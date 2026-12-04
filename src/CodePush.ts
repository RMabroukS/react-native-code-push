import * as React from "react";
import { AppState, Linking, Platform } from "react-native";
import hoistStatics from "hoist-non-react-statics";

import {
  AcquisitionClient,
  type AcquisitionConfig,
  type QueryPackage,
  type RemotePackageInfo,
  type ReportEventsResult,
  type StoreUpdateRequirement,
  type UpdateCheckDetails,
} from "./acquisition";
import { Alert, type DialogButton } from "./AlertAdapter";
import {
  CheckFrequency,
  DEFAULT_ROLLBACK_RETRY_OPTIONS,
  DEFAULT_STORE_UPDATE_PROMPT,
  DEFAULT_UPDATE_DIALOG,
  DeploymentStatus,
  InstallMode,
  SyncStatus,
  UpdateState,
} from "./constants";
import log from "./logging";
import { getNativeCodePush, hasNativeCodePush, setNativeCodePush, type NativeCodePush } from "./native";
import createPackageMixins from "./packageMixins";
import { Telemetry, type AttributeValue, type Attributes } from "./telemetry";
import { PLUGIN_VERSION } from "./version";
import type {
  CodePushOptions,
  CrashReportingOptions,
  DownloadProgressCallback,
  HandleBinaryVersionMismatchCallback,
  LocalPackage,
  NativeConfiguration,
  RemotePackage,
  RollbackRetryOptions,
  StatusReport,
  StoreUpdatePrompt,
  SyncOptions,
  SyncStatusChangedCallback,
  UpdateDialog,
} from "./types";

/** Interface of the acquisition client (replaceable in tests via setUpTestDependencies). */
export interface AcquisitionSdkLike {
  queryUpdateWithCurrentPackage(queryPackage: QueryPackage): ReturnType<AcquisitionClient["queryUpdateWithCurrentPackage"]>;
  reportStatusDeploy: AcquisitionClient["reportStatusDeploy"];
  reportStatusDownload: AcquisitionClient["reportStatusDownload"];
  /** SDK protocol v1 device reports (optional for replacement clients). */
  reportEvents?: AcquisitionClient["reportEvents"];
  /** 10.0.0-alpha.3: update check + minimum supported version (optional for replacement clients). */
  queryUpdate?(queryPackage: QueryPackage): Promise<UpdateCheckDetails>;
}
export type AcquisitionSdkConstructor = new (config: AcquisitionConfig) => AcquisitionSdkLike;

let AcquisitionSdk: AcquisitionSdkConstructor = AcquisitionClient;
let testConfig: NativeConfiguration | undefined;

// Segments (custom attributes) and crash/session reporting. One instance per JS runtime.
const telemetry = new Telemetry({
  getNative: () => (hasNativeCodePush() ? getNativeCodePush() : null),
  getConfiguration: () => getConfiguration(),
  send: async (config: NativeConfiguration, body: Record<string, unknown>): Promise<ReportEventsResult> => {
    const sdk = createSdk(config);
    if (typeof sdk.reportEvents === "function") {
      return sdk.reportEvents(body);
    }
    return new AcquisitionClient(acquisitionConfig(config)).reportEvents(body);
  },
  sdkVersion: PLUGIN_VERSION,
});

const PackageMixins = createPackageMixins(getNativeCodePush, {
  event: (message) => telemetry.event(message),
  beforeRestart: () => telemetry.beforeRestart(),
});

function acquisitionConfig(config: NativeConfiguration & { deploymentKey?: string }): AcquisitionConfig {
  let deviceContext: AcquisitionConfig["deviceContext"];
  try {
    deviceContext = telemetry.deviceContext(config);
  } catch {
    deviceContext = undefined;
  }
  return {
    serverUrl: config.serverUrl ?? "",
    deploymentKey: config.deploymentKey ?? "",
    appVersion: config.appVersion,
    clientUniqueId: config.clientUniqueId,
    deviceContext,
  };
}

function createSdk(config: NativeConfiguration & { deploymentKey?: string }): AcquisitionSdkLike {
  return new AcquisitionSdk(acquisitionConfig(config));
}

async function checkForUpdate(
  deploymentKey: string | null = null,
  handleBinaryVersionMismatchCallback: HandleBinaryVersionMismatchCallback | null = null,
): Promise<RemotePackage | null> {
  return (await checkForUpdateDetailed(deploymentKey, handleBinaryVersionMismatchCallback)).remotePackage;
}

/**
 * 10.0.0-alpha.3: asks the server for the deployment's minimum supported binary version. Resolves
 * null when none is set (or the server does not support it); `required` is true when this binary
 * is below it and the user should update from the store.
 */
async function getUpdateRequirement(deploymentKey: string | null = null): Promise<StoreUpdateRequirement | null> {
  return (await checkForUpdateDetailed(deploymentKey, null)).storeUpdate;
}

async function checkForUpdateDetailed(
  deploymentKey: string | null,
  handleBinaryVersionMismatchCallback: HandleBinaryVersionMismatchCallback | null,
): Promise<{ remotePackage: RemotePackage | null; storeUpdate: StoreUpdateRequirement | null }> {
  /*
   * Before we ask the server if an update exists, we
   * need to retrieve three pieces of information from the
   * native side: deployment key, app version (e.g. 1.0.1)
   * and the hash of the currently running update (if there is one).
   * This allows the client to only receive updates which are targetted
   * for their specific deployment and version and which are actually
   * different from the CodePush update they have already installed.
   */
  const nativeConfig = await getConfiguration();
  /*
   * If a deployment key was explicitly provided,
   * then let's override the one we retrieved
   * from the native-side of the app. This allows
   * dynamically "redirecting" end-users at different
   * deployments (e.g. an early access deployment for insiders).
   */
  const config = deploymentKey ? { ...nativeConfig, deploymentKey } : nativeConfig;
  const sdk = createSdk(config);

  // Use dynamically overridden getCurrentPackage() during tests.
  const localPackage = await CodePush.getCurrentPackage();

  /*
   * If the app has a previously installed update, and that update
   * was targetted at the same app version that is currently running,
   * then we want to use its package hash to determine whether a new
   * release has been made on the server. Otherwise, we only need
   * to send the app version to the server, since we are interested
   * in any updates for current binary version, regardless of hash.
   */
  let queryPackage: QueryPackage;
  if (localPackage) {
    queryPackage = localPackage;
  } else {
    queryPackage = { appVersion: config.appVersion };
    if (Platform.OS === "ios" && config.packageHash) {
      queryPackage.packageHash = config.packageHash;
    }
  }

  telemetry.event("Checking for update");
  let update: Awaited<ReturnType<AcquisitionSdkLike["queryUpdateWithCurrentPackage"]>>;
  let storeUpdate: StoreUpdateRequirement | null = null;
  if (typeof sdk.queryUpdate === "function") {
    const details = await sdk.queryUpdate(queryPackage);
    update = details.update;
    storeUpdate = details.storeUpdate;
  } else {
    update = await sdk.queryUpdateWithCurrentPackage(queryPackage);
  }
  if (storeUpdate && storeUpdate.required) {
    log(`This binary (${config.appVersion}) is below the minimum supported version ${storeUpdate.minAppVersion}: update from the store.`);
  }

  /*
   * There are four cases where checkForUpdate will resolve to null:
   * ----------------------------------------------------------------
   * 1) The server said there isn't an update. This is the most common case.
   * 2) The server said there is an update but it requires a newer binary version.
   *    This would occur when end-users are running an older binary version than
   *    is available, and CodePush is making sure they don't get an update that
   *    potentially wouldn't be compatible with what they are running.
   * 3) The server said there is an update, but the update's hash is the same as
   *    the currently running update. This should _never_ happen, unless there is a
   *    bug in the server, but we're adding this check just to double-check that the
   *    client app is resilient to a potential issue with the update check.
   * 4) The server said there is an update, but the update's hash is the same as that
   *    of the binary's currently running version. This should only happen in Android -
   *    unlike iOS, we don't attach the binary's hash to the updateCheck request
   *    because we want to avoid having to install diff updates against the binary's
   *    version, which we can't do yet on Android.
   */
  if (!update || "updateAppVersion" in update) {
    if (update && update.updateAppVersion) {
      log("An update is available but it is not targeting the binary version of your app.");
      if (handleBinaryVersionMismatchCallback && typeof handleBinaryVersionMismatchCallback === "function") {
        handleBinaryVersionMismatchCallback(update as unknown as RemotePackage);
      }
    }
    return { remotePackage: null, storeUpdate };
  }

  const remoteInfo: RemotePackageInfo = update;
  if (
    (localPackage && remoteInfo.packageHash === localPackage.packageHash) ||
    ((!localPackage || (localPackage as { _isDebugOnly?: boolean })._isDebugOnly) && config.packageHash === remoteInfo.packageHash)
  ) {
    return { remotePackage: null, storeUpdate };
  }

  const remotePackage = {
    ...remoteInfo,
    ...PackageMixins.remote((pkg) => sdk.reportStatusDownload(pkg)),
  } as unknown as RemotePackage;
  remotePackage.failedInstall = await getNativeCodePush().isFailedUpdate(remotePackage.packageHash);
  remotePackage.deploymentKey = deploymentKey || (nativeConfig.deploymentKey ?? "");
  remotePackage.storeUpdateRequired = !!(storeUpdate && storeUpdate.required);
  remotePackage.storeUpdate = storeUpdate;
  return { remotePackage, storeUpdate };
}

/** sync({ storeUpdatePrompt }): asks the user to update from the store. Resolves when a button is pressed. */
function showStoreUpdatePrompt(option: StoreUpdatePrompt | true, requirement: StoreUpdateRequirement): Promise<void> {
  const custom: StoreUpdatePrompt = typeof option === "object" && option ? option : {};
  const prompt = { ...DEFAULT_STORE_UPDATE_PROMPT, ...custom };
  const message = custom.message || requirement.message || DEFAULT_STORE_UPDATE_PROMPT.message;
  return new Promise<void>((resolve) => {
    const buttons: DialogButton[] = [];
    if (prompt.allowLater) {
      buttons.push({ text: prompt.laterButtonLabel, onPress: () => resolve() });
    }
    buttons.push({
      text: prompt.updateButtonLabel,
      onPress: () => {
        if (requirement.storeUrl) {
          Promise.resolve(Linking.openURL(requirement.storeUrl)).catch((error: unknown) =>
            log(`Could not open the store page ${requirement.storeUrl}: ${(error as Error)?.message ?? error}`),
          );
        } else {
          log("A store update is required, but the server has no store URL for this platform.");
        }
        resolve();
      },
    });
    Alert.alert(prompt.title, message, buttons);
  });
}

const getConfiguration = (() => {
  let config: NativeConfiguration | undefined;
  return async function getConfiguration(): Promise<NativeConfiguration> {
    if (config) {
      return config;
    } else if (testConfig) {
      return testConfig;
    } else {
      config = (await getNativeCodePush().getConfiguration()) as NativeConfiguration;
      return config;
    }
  };
})();

async function getCurrentPackage(): Promise<LocalPackage | null> {
  return await getUpdateMetadata(UpdateState.LATEST);
}

async function getUpdateMetadata(updateState?: UpdateState): Promise<LocalPackage | null> {
  const NativeCodePush = getNativeCodePush();
  const metadata = await NativeCodePush.getUpdateMetadata(updateState ?? UpdateState.RUNNING);
  if (!metadata) {
    return null;
  }
  const updateMetadata = { ...PackageMixins.local, ...(metadata as object) } as unknown as LocalPackage;
  updateMetadata.failedInstall = await NativeCodePush.isFailedUpdate(updateMetadata.packageHash);
  updateMetadata.isFirstRun = await NativeCodePush.isFirstRun(updateMetadata.packageHash);
  return updateMetadata;
}

// This ensures that notifyApplicationReadyInternal is only called once
// in the lifetime of this module instance.
const notifyApplicationReady = (() => {
  let notifyApplicationReadyPromise: Promise<StatusReport | void> | undefined;
  return (): Promise<StatusReport | void> => {
    if (!notifyApplicationReadyPromise) {
      notifyApplicationReadyPromise = notifyApplicationReadyInternal();
    }
    return notifyApplicationReadyPromise;
  };
})();

async function notifyApplicationReadyInternal(): Promise<StatusReport | void> {
  // Apps that do not use the codePush() HOC get crash reporting with the default settings here.
  startCrashReporting();
  const NativeCodePush = getNativeCodePush();
  await NativeCodePush.notifyApplicationReady();
  telemetry.event("notifyAppReady");
  const statusReport = (await NativeCodePush.getNewStatusReport()) as StatusReport | null | "";
  if (statusReport) {
    if (statusReport.package && statusReport.status === DeploymentStatus.FAILED) {
      telemetry.event(`Rolled back ${statusReport.package.label}`);
    } else if (statusReport.package) {
      telemetry.event(`Running ${statusReport.package.label} (first run)`);
    }
    void tryReportStatus(statusReport); // Don't wait for this to complete.
    return statusReport;
  }
  return undefined;
}

async function tryReportStatus(statusReport: StatusReport, retryOnAppResume?: { remove(): void }): Promise<void> {
  const NativeCodePush = getNativeCodePush();
  const config = { ...(await getConfiguration()) };
  const previousLabelOrAppVersion = statusReport.previousLabelOrAppVersion;
  const previousDeploymentKey = statusReport.previousDeploymentKey || config.deploymentKey;
  try {
    if (statusReport.appVersion) {
      log(`Reporting binary update (${statusReport.appVersion})`);

      if (!config.deploymentKey) {
        throw new Error("Deployment key is missed");
      }

      const sdk = createSdk(config);
      await sdk.reportStatusDeploy(/* deployedPackage */ null, /* status */ null, previousLabelOrAppVersion, previousDeploymentKey);
    } else {
      const pkg = statusReport.package!;
      const label = pkg.label;
      if (statusReport.status === DeploymentStatus.SUCCEEDED) {
        log(`Reporting CodePush update success (${label})`);
      } else {
        log(`Reporting CodePush update rollback (${label})`);
        await NativeCodePush.setLatestRollbackInfo(pkg.packageHash);
      }

      config.deploymentKey = pkg.deploymentKey;
      const sdk = createSdk(config);
      await sdk.reportStatusDeploy(pkg, statusReport.status, previousLabelOrAppVersion, previousDeploymentKey);
    }

    NativeCodePush.recordStatusReported(statusReport as unknown as Object);
    if (retryOnAppResume) {
      retryOnAppResume.remove();
    }
  } catch (e) {
    log(`Report status failed: ${(e as Error)?.message ?? e} ${JSON.stringify(statusReport)}`);
    NativeCodePush.saveStatusReportForRetry(statusReport as unknown as Object);
    // Try again when the app resumes
    if (!retryOnAppResume) {
      const resumeListener = AppState.addEventListener("change", async (newState) => {
        if (newState !== "active") return;
        const refreshedStatusReport = (await NativeCodePush.getNewStatusReport()) as StatusReport | null | "";
        if (refreshedStatusReport) {
          void tryReportStatus(refreshedStatusReport, resumeListener);
        } else {
          resumeListener.remove();
        }
      });
    }
  }
}

async function shouldUpdateBeIgnored(
  remotePackage: RemotePackage | null,
  syncOptions: Required<Pick<SyncOptions, "ignoreFailedUpdates">> & { rollbackRetryOptions?: RollbackRetryOptions | null | unknown },
): Promise<boolean> {
  let { rollbackRetryOptions } = syncOptions;

  const isFailedPackage = remotePackage && remotePackage.failedInstall;
  if (!isFailedPackage || !syncOptions.ignoreFailedUpdates) {
    return false;
  }

  if (!rollbackRetryOptions) {
    return true;
  }

  if (typeof rollbackRetryOptions !== "object") {
    rollbackRetryOptions = CodePush.DEFAULT_ROLLBACK_RETRY_OPTIONS;
  } else {
    rollbackRetryOptions = { ...CodePush.DEFAULT_ROLLBACK_RETRY_OPTIONS, ...(rollbackRetryOptions as RollbackRetryOptions) };
  }
  const retryOptions = rollbackRetryOptions as Required<RollbackRetryOptions>;

  if (!validateRollbackRetryOptions(retryOptions)) {
    return true;
  }

  const latestRollbackInfo = (await getNativeCodePush().getLatestRollbackInfo()) as LatestRollbackInfo | null;
  if (!validateLatestRollbackInfo(latestRollbackInfo, remotePackage!.packageHash)) {
    log("The latest rollback info is not valid.");
    return true;
  }

  const { delayInHours, maxRetryAttempts } = retryOptions;
  const hoursSinceLatestRollback = (Date.now() - latestRollbackInfo!.time) / (1000 * 60 * 60);
  if (hoursSinceLatestRollback >= delayInHours && maxRetryAttempts >= latestRollbackInfo!.count) {
    log("Previous rollback should be ignored due to rollback retry options.");
    return false;
  }

  return true;
}

interface LatestRollbackInfo {
  time: number;
  count: number;
  packageHash: string;
}

function validateLatestRollbackInfo(latestRollbackInfo: LatestRollbackInfo | null, packageHash: string): boolean {
  return !!(
    latestRollbackInfo &&
    latestRollbackInfo.time &&
    latestRollbackInfo.count &&
    latestRollbackInfo.packageHash &&
    latestRollbackInfo.packageHash === packageHash
  );
}

function validateRollbackRetryOptions(rollbackRetryOptions: RollbackRetryOptions): boolean {
  if (typeof rollbackRetryOptions.delayInHours !== "number") {
    log("The 'delayInHours' rollback retry parameter must be a number.");
    return false;
  }

  if (typeof rollbackRetryOptions.maxRetryAttempts !== "number") {
    log("The 'maxRetryAttempts' rollback retry parameter must be a number.");
    return false;
  }

  if (rollbackRetryOptions.maxRetryAttempts < 1) {
    log("The 'maxRetryAttempts' rollback retry parameter cannot be less then 1.");
    return false;
  }

  return true;
}

/**
 * Test hook. Replaces the acquisition client class, the native configuration and/or the native
 * module (any argument may be null/undefined to keep the current one).
 */
function setUpTestDependencies(
  testSdk?: AcquisitionSdkConstructor | null,
  providedTestConfig?: NativeConfiguration | null,
  testNativeBridge?: NativeCodePush | null,
): void {
  if (testSdk) AcquisitionSdk = testSdk;
  if (providedTestConfig) testConfig = providedTestConfig;
  if (testNativeBridge) setNativeCodePush(testNativeBridge);
}

async function restartApp(onlyIfUpdateIsPending = false): Promise<void> {
  telemetry.beforeRestart();
  getNativeCodePush().restartApp(onlyIfUpdateIsPending);
}

/**
 * Starts crash and session reporting (once per JS runtime; release builds only). Called by the
 * codePush() HOC with its options and by notifyAppReady()/sync() with the defaults; call it
 * yourself at the top of index.js to also catch errors thrown before the root component mounts.
 */
function startCrashReporting(options: CrashReportingOptions = {}): void {
  telemetry.startCrashReporting(options);
}

/**
 * Sets custom segment attributes (persisted on the device, sent with every update check).
 * `null` removes a key. Returns the resulting attributes.
 */
function setAttributes(attributes: Record<string, AttributeValue | null | undefined>): Attributes {
  return telemetry.setAttributes(attributes);
}

function getAttributes(): Attributes {
  return telemetry.getAttributes();
}

function clearAttributes(): void {
  telemetry.clearAttributes();
}

/** Adds an app breadcrumb (sent with the next error report; do not put personal data in it). */
function addBreadcrumb(message: string, category?: string): void {
  telemetry.addBreadcrumb(message, category);
}

function allowRestart(): Promise<void> {
  return getNativeCodePush().allow();
}

function disallowRestart(): Promise<void> {
  return getNativeCodePush().disallow();
}

function clearUpdates(): void {
  getNativeCodePush().clearUpdates();
}

// This function allows only one syncInternal operation to proceed at any given time.
// Parallel calls to sync() while one is ongoing yields CodePush.SyncStatus.SYNC_IN_PROGRESS.
const sync = (() => {
  let syncInProgress = false;
  const setSyncCompleted = () => {
    syncInProgress = false;
  };

  return (
    options: SyncOptions = {},
    syncStatusChangeCallback?: SyncStatusChangedCallback,
    downloadProgressCallback?: DownloadProgressCallback,
    handleBinaryVersionMismatchCallback?: HandleBinaryVersionMismatchCallback,
  ): Promise<SyncStatus> => {
    let syncStatusCallbackWithTryCatch: SyncStatusChangedCallback | undefined;
    let downloadProgressCallbackWithTryCatch: DownloadProgressCallback | undefined;
    if (typeof syncStatusChangeCallback === "function") {
      syncStatusCallbackWithTryCatch = (...args) => {
        try {
          syncStatusChangeCallback(...args);
        } catch (error) {
          log(`An error has occurred : ${(error as Error).stack}`);
        }
      };
    }

    if (typeof downloadProgressCallback === "function") {
      downloadProgressCallbackWithTryCatch = (...args) => {
        try {
          downloadProgressCallback(...args);
        } catch (error) {
          log(`An error has occurred: ${(error as Error).stack}`);
        }
      };
    }

    if (syncInProgress) {
      if (typeof syncStatusCallbackWithTryCatch === "function") {
        syncStatusCallbackWithTryCatch(SyncStatus.SYNC_IN_PROGRESS);
      } else {
        log("Sync already in progress.");
      }
      return Promise.resolve(SyncStatus.SYNC_IN_PROGRESS);
    }

    syncInProgress = true;
    const syncPromise = syncInternal(
      options,
      syncStatusCallbackWithTryCatch,
      downloadProgressCallbackWithTryCatch,
      handleBinaryVersionMismatchCallback,
    );
    syncPromise.then(setSyncCompleted).catch(setSyncCompleted);

    return syncPromise;
  };
})();

/*
 * The syncInternal method provides a simple, one-line experience for
 * incorporating the check, download and installation of an update.
 *
 * It simply composes the existing API methods together and adds additional
 * support for respecting mandatory updates, ignoring previously failed
 * releases, and displaying a standard confirmation UI to the end-user
 * when an update is available.
 */
async function syncInternal(
  options: SyncOptions = {},
  syncStatusChangeCallback?: SyncStatusChangedCallback,
  downloadProgressCallback?: DownloadProgressCallback,
  handleBinaryVersionMismatchCallback?: HandleBinaryVersionMismatchCallback,
): Promise<SyncStatus> {
  let resolvedInstallMode: InstallMode | undefined;
  const syncOptions = {
    deploymentKey: null as string | null,
    ignoreFailedUpdates: true,
    rollbackRetryOptions: null as RollbackRetryOptions | null,
    installMode: InstallMode.ON_NEXT_RESTART,
    mandatoryInstallMode: InstallMode.IMMEDIATE,
    minimumBackgroundDuration: 0,
    updateDialog: null as UpdateDialog | true | null,
    storeUpdatePrompt: false as StoreUpdatePrompt | boolean,
    ...options,
  };

  const userStatusCallback: SyncStatusChangedCallback =
    typeof syncStatusChangeCallback === "function"
      ? syncStatusChangeCallback
      : (syncStatus) => {
          switch (syncStatus) {
            case SyncStatus.CHECKING_FOR_UPDATE:
              log("Checking for update.");
              break;
            case SyncStatus.AWAITING_USER_ACTION:
              log("Awaiting user action.");
              break;
            case SyncStatus.DOWNLOADING_PACKAGE:
              log("Downloading package.");
              break;
            case SyncStatus.INSTALLING_UPDATE:
              log("Installing update.");
              break;
            case SyncStatus.UP_TO_DATE:
              log("App is up to date.");
              break;
            case SyncStatus.UPDATE_IGNORED:
              log("User cancelled the update.");
              break;
            case SyncStatus.UPDATE_INSTALLED:
              if (resolvedInstallMode === InstallMode.ON_NEXT_RESTART) {
                log("Update is installed and will be run on the next app restart.");
              } else if (resolvedInstallMode === InstallMode.ON_NEXT_RESUME) {
                if (syncOptions.minimumBackgroundDuration > 0) {
                  log(
                    `Update is installed and will be run after the app has been in the background for at least ${syncOptions.minimumBackgroundDuration} seconds.`,
                  );
                } else {
                  log("Update is installed and will be run when the app next resumes.");
                }
              }
              break;
            case SyncStatus.UNKNOWN_ERROR:
              log("An unknown error occurred.");
              break;
            case SyncStatus.STORE_UPDATE_REQUIRED:
              log("This version is no longer supported: the user was asked to update from the store.");
              break;
          }
        };
  const statusCallback: SyncStatusChangedCallback = (syncStatus) => {
    telemetry.event(`sync: ${SyncStatus[syncStatus] ?? syncStatus}`);
    userStatusCallback(syncStatus);
  };

  try {
    await CodePush.notifyApplicationReady();

    statusCallback(SyncStatus.CHECKING_FOR_UPDATE);
    const { remotePackage, storeUpdate } = await checkForUpdateDetailed(syncOptions.deploymentKey, handleBinaryVersionMismatchCallback ?? null);

    // 10.0.0-alpha.3: below the minimum supported version, ask for a store update instead of an OTA install.
    if (syncOptions.storeUpdatePrompt && storeUpdate && storeUpdate.required) {
      statusCallback(SyncStatus.AWAITING_USER_ACTION);
      await showStoreUpdatePrompt(syncOptions.storeUpdatePrompt as StoreUpdatePrompt | true, storeUpdate);
      statusCallback(SyncStatus.STORE_UPDATE_REQUIRED);
      return SyncStatus.STORE_UPDATE_REQUIRED;
    }

    const doDownloadAndInstall = async (): Promise<SyncStatus> => {
      statusCallback(SyncStatus.DOWNLOADING_PACKAGE);
      const localPackage = await remotePackage!.download(downloadProgressCallback);

      // Determine the correct install mode based on whether the update is mandatory or not.
      resolvedInstallMode = localPackage.isMandatory ? syncOptions.mandatoryInstallMode : syncOptions.installMode;

      statusCallback(SyncStatus.INSTALLING_UPDATE);
      await (localPackage.install as (mode: InstallMode, minBg: number, cb: () => void) => Promise<void>).call(
        localPackage,
        resolvedInstallMode,
        syncOptions.minimumBackgroundDuration,
        () => {
          statusCallback(SyncStatus.UPDATE_INSTALLED);
        },
      );

      return SyncStatus.UPDATE_INSTALLED;
    };

    const updateShouldBeIgnored = await shouldUpdateBeIgnored(remotePackage, syncOptions);

    if (!remotePackage || updateShouldBeIgnored) {
      if (updateShouldBeIgnored) {
        log("An update is available, but it is being ignored due to having been previously rolled back.");
      }

      const currentPackage = await CodePush.getCurrentPackage();
      if (currentPackage && currentPackage.isPending) {
        statusCallback(SyncStatus.UPDATE_INSTALLED);
        return SyncStatus.UPDATE_INSTALLED;
      } else {
        statusCallback(SyncStatus.UP_TO_DATE);
        return SyncStatus.UP_TO_DATE;
      }
    } else if (syncOptions.updateDialog) {
      // updateDialog supports any truthy value (e.g. true, "goo", 12),
      // but we should treat a non-object value as just the default dialog
      const updateDialog: Required<UpdateDialog> =
        typeof syncOptions.updateDialog !== "object"
          ? CodePush.DEFAULT_UPDATE_DIALOG
          : { ...CodePush.DEFAULT_UPDATE_DIALOG, ...syncOptions.updateDialog };

      return await new Promise<SyncStatus>((resolve, reject) => {
        let message: string;
        let installButtonText: string;

        const dialogButtons: DialogButton[] = [];

        if (remotePackage.isMandatory) {
          message = updateDialog.mandatoryUpdateMessage;
          installButtonText = updateDialog.mandatoryContinueButtonLabel;
        } else {
          message = updateDialog.optionalUpdateMessage;
          installButtonText = updateDialog.optionalInstallButtonLabel;
          // Since this is an optional update, add a button
          // to allow the end-user to ignore it
          dialogButtons.push({
            text: updateDialog.optionalIgnoreButtonLabel,
            onPress: () => {
              statusCallback(SyncStatus.UPDATE_IGNORED);
              resolve(SyncStatus.UPDATE_IGNORED);
            },
          });
        }

        // Since the install button should be placed to the
        // right of any other button, add it last
        dialogButtons.push({
          text: installButtonText,
          onPress: () => {
            doDownloadAndInstall().then(resolve, reject);
          },
        });

        // If the update has a description, and the developer
        // explicitly chose to display it, then set that as the message
        if (updateDialog.appendReleaseDescription && remotePackage.description) {
          message += `${updateDialog.descriptionPrefix} ${remotePackage.description}`;
        }

        statusCallback(SyncStatus.AWAITING_USER_ACTION);
        Alert.alert(updateDialog.title, message, dialogButtons);
      });
    } else {
      return await doDownloadAndInstall();
    }
  } catch (error) {
    statusCallback(SyncStatus.UNKNOWN_ERROR);
    log((error as Error).message);
    throw error;
  }
}

/** Methods a root component may implement to observe the sync performed by the codePush() HOC. */
interface CodePushAwareComponent {
  codePushStatusDidChange?: SyncStatusChangedCallback;
  codePushDownloadDidProgress?: DownloadProgressCallback;
  codePushOnBinaryVersionMismatch?: HandleBinaryVersionMismatchCallback;
}

type AnyComponent = React.ComponentType<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Higher-order component (also usable as a decorator): `codePush(App)` or
 * `codePush(options)(App)`. Syncs on mount according to `options.checkFrequency`.
 */
function codePushify<C extends AnyComponent>(options: CodePushOptions): (RootComponent: C) => C;
function codePushify<C extends AnyComponent>(RootComponent: C): C;
function codePushify<C extends AnyComponent>(options: CodePushOptions | C = {}): C | ((RootComponent: C) => C) {
  const decorator = (RootComponent: C): C => {
    const syncOptions = (typeof options === "function" ? {} : options) as CodePushOptions;
    if (hasNativeCodePush()) {
      startCrashReporting({ enabled: syncOptions.crashReporting, sampleRate: syncOptions.sampleRate });
    }

    class CodePushComponent extends React.Component<Record<string, unknown>> {
      private rootComponentRef = React.createRef<CodePushAwareComponent>();
      private appStateSubscription?: { remove(): void };

      componentDidMount() {
        if (!hasNativeCodePush()) {
          log("The CodePush module doesn't appear to be properly installed. Please double-check that everything is setup correctly.");
          return;
        }

        if (syncOptions.checkFrequency === CheckFrequency.MANUAL) {
          void CodePush.notifyAppReady();
        } else {
          const rootComponentInstance = this.rootComponentRef.current;

          let syncStatusCallback: SyncStatusChangedCallback | undefined;
          if (rootComponentInstance && rootComponentInstance.codePushStatusDidChange) {
            syncStatusCallback = rootComponentInstance.codePushStatusDidChange.bind(rootComponentInstance);
          }

          let downloadProgressCallback: DownloadProgressCallback | undefined;
          if (rootComponentInstance && rootComponentInstance.codePushDownloadDidProgress) {
            downloadProgressCallback = rootComponentInstance.codePushDownloadDidProgress.bind(rootComponentInstance);
          }

          let handleBinaryVersionMismatchCallback: HandleBinaryVersionMismatchCallback | undefined;
          if (rootComponentInstance && rootComponentInstance.codePushOnBinaryVersionMismatch) {
            handleBinaryVersionMismatchCallback = rootComponentInstance.codePushOnBinaryVersionMismatch.bind(rootComponentInstance);
          }

          CodePush.sync(syncOptions, syncStatusCallback, downloadProgressCallback, handleBinaryVersionMismatchCallback).catch(() => {
            // Already logged and reported through syncStatusCallback (UNKNOWN_ERROR).
          });

          if (syncOptions.checkFrequency === CheckFrequency.ON_APP_RESUME) {
            this.appStateSubscription = AppState.addEventListener("change", (newState) => {
              if (newState === "active") {
                CodePush.sync(syncOptions, syncStatusCallback, downloadProgressCallback).catch(() => {});
              }
            });
          }
        }
      }

      componentWillUnmount() {
        if (this.appStateSubscription) {
          this.appStateSubscription.remove();
        }
      }

      render() {
        const props: Record<string, unknown> = { ...this.props };

        // We can set ref property on class components only (not stateless)
        // Check it by render method
        if (RootComponent.prototype && (RootComponent.prototype as { render?: unknown }).render) {
          props.ref = this.rootComponentRef;
        }

        return React.createElement(RootComponent, props);
      }
    }

    return hoistStatics(CodePushComponent, RootComponent) as unknown as C;
  };

  if (typeof options === "function") {
    // Infer that the root component was directly passed to us.
    return decorator(options);
  }
  return decorator;
}

const CodePush = Object.assign(codePushify, {
  AcquisitionSdk: AcquisitionClient as AcquisitionSdkConstructor,
  checkForUpdate,
  getUpdateRequirement,
  getConfiguration,
  getCurrentPackage,
  getUpdateMetadata,
  log,
  notifyAppReady: notifyApplicationReady,
  notifyApplicationReady,
  restartApp,
  setUpTestDependencies,
  startCrashReporting,
  setAttributes,
  setSegmentAttributes: setAttributes,
  getAttributes,
  clearAttributes,
  addBreadcrumb,
  /** @internal Tests and diagnostics. */
  _telemetry: telemetry,
  sync,
  disallowRestart,
  allowRestart,
  clearUpdates,
  InstallMode,
  SyncStatus,
  CheckFrequency,
  UpdateState,
  DeploymentStatus,
  DEFAULT_UPDATE_DIALOG: DEFAULT_UPDATE_DIALOG as Required<UpdateDialog>,
  DEFAULT_STORE_UPDATE_PROMPT: DEFAULT_STORE_UPDATE_PROMPT as Required<StoreUpdatePrompt>,
  DEFAULT_ROLLBACK_RETRY_OPTIONS: DEFAULT_ROLLBACK_RETRY_OPTIONS as Required<RollbackRetryOptions>,
});

if (!hasNativeCodePush()) {
  log("The CodePush module doesn't appear to be properly installed. Please double-check that everything is setup correctly.");
}

export default CodePush;
