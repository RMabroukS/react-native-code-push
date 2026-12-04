/**
 * Public enums and defaults. The numeric values are fixed and match the native enums
 * (CodePushInstallMode / CodePushUpdateState on iOS and Android).
 */

/** Indicates when you would like an installed update to actually be applied. */
export enum InstallMode {
  /** Restart the app immediately after the update is installed. */
  IMMEDIATE = 0,
  /** Don't restart the app; the update is applied on the next app start. */
  ON_NEXT_RESTART = 1,
  /** Apply the update the next time the app comes back to the foreground. */
  ON_NEXT_RESUME = 2,
  /** Apply the update while the app is in the background (after minimumBackgroundDuration). */
  ON_NEXT_SUSPEND = 3,
}

/** Indicates the current status of a sync operation. */
export enum SyncStatus {
  UP_TO_DATE = 0,
  UPDATE_INSTALLED = 1,
  UPDATE_IGNORED = 2,
  UNKNOWN_ERROR = 3,
  SYNC_IN_PROGRESS = 4,
  CHECKING_FOR_UPDATE = 5,
  AWAITING_USER_ACTION = 6,
  DOWNLOADING_PACKAGE = 7,
  INSTALLING_UPDATE = 8,
  /**
   * 10.0.0-alpha.3: this binary is below the deployment's minimum supported version and
   * sync({ storeUpdatePrompt }) asked the user to update from the store (no OTA update installed).
   */
  STORE_UPDATE_REQUIRED = 9,
}

/** Indicates the state that an update is currently in. */
export enum UpdateState {
  RUNNING = 0,
  PENDING = 1,
  LATEST = 2,
}

/** Indicates the status of a deployment (after installing and restarting). */
export enum DeploymentStatus {
  FAILED = "DeploymentFailed",
  SUCCEEDED = "DeploymentSucceeded",
}

/** Indicates when you would like to check for (and install) updates from the server. */
export enum CheckFrequency {
  ON_APP_START = 0,
  ON_APP_RESUME = 1,
  MANUAL = 2,
}

export const DEFAULT_UPDATE_DIALOG = {
  appendReleaseDescription: false,
  descriptionPrefix: " Description: ",
  mandatoryContinueButtonLabel: "Continue",
  mandatoryUpdateMessage: "An update is available that must be installed.",
  optionalIgnoreButtonLabel: "Ignore",
  optionalInstallButtonLabel: "Install",
  optionalUpdateMessage: "An update is available. Would you like to install it?",
  title: "Update available",
};

/** Default texts of sync({ storeUpdatePrompt: true }) (English; every field can be overridden). */
export const DEFAULT_STORE_UPDATE_PROMPT = {
  title: "Update required",
  message: "This version of the app is no longer supported. Please update to the latest version.",
  updateButtonLabel: "Update",
  laterButtonLabel: "Later",
  allowLater: false,
};

export const DEFAULT_ROLLBACK_RETRY_OPTIONS = {
  delayInHours: 24,
  maxRetryAttempts: 1,
};
