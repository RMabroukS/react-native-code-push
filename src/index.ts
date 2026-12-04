/**
 * @rmabrouks/react-native-code-push
 *
 * Drop-in replacement for `react-native-code-push`: the default export has the same shape
 * (codePush() HOC/decorator + sync, checkForUpdate, InstallMode, SyncStatus, ...), so apps only
 * change the import path.
 */
import CodePushImpl from "./CodePush";
import type * as Constants from "./constants";
import type * as Types from "./types";

/*
 * Type-only namespace so that `CodePush.SyncStatus`, `CodePush.InstallMode`, ... keep working in
 * type positions (e.g. `codePushStatusDidChange(status: CodePush.SyncStatus)`), as with the
 * Microsoft typings. Values come from the object below; this namespace emits no code.
 */
// eslint-disable-next-line @typescript-eslint/no-namespace
declare namespace CodePush {
  type InstallMode = Constants.InstallMode;
  type SyncStatus = Constants.SyncStatus;
  type UpdateState = Constants.UpdateState;
  type DeploymentStatus = Constants.DeploymentStatus;
  type CheckFrequency = Constants.CheckFrequency;
  type CodePushOptions = Types.CodePushOptions;
  type SyncOptions = Types.SyncOptions;
  type UpdateDialog = Types.UpdateDialog;
  type RollbackRetryOptions = Types.RollbackRetryOptions;
  type LocalPackage = Types.LocalPackage;
  type RemotePackage = Types.RemotePackage;
  type Package = Types.Package;
  type DownloadProgress = Types.DownloadProgress;
  type StatusReport = Types.StatusReport;
  type CrashReportingOptions = Types.CrashReportingOptions;
  type SegmentAttributes = Types.SegmentAttributes;
  type SegmentAttributeValue = Types.SegmentAttributeValue;
  type StoreUpdatePrompt = Types.StoreUpdatePrompt;
  type StoreUpdateRequirement = Types.StoreUpdateRequirement;
}

const CodePush = CodePushImpl;

export default CodePush;

export { InstallMode, SyncStatus, UpdateState, DeploymentStatus, CheckFrequency } from "./constants";
export type {
  CodePushOptions,
  CrashReportingOptions,
  SegmentAttributes,
  SegmentAttributeValue,
  DownloadProgress,
  DownloadProgressCallback,
  HandleBinaryVersionMismatchCallback,
  LocalPackage,
  NativeConfiguration,
  Package,
  RemotePackage,
  RollbackRetryOptions,
  StatusReport,
  StoreUpdatePrompt,
  StoreUpdateRequirement,
  SyncOptions,
  SyncStatusChangedCallback,
  UpdateDialog,
} from "./types";
export {
  AcquisitionClient,
  CodePushHttpError,
  CodePushDeployStatusError,
  CodePushPackageError,
  type AcquisitionConfig,
  type AcquisitionOptions,
  type DeviceContext,
  type ReportEventsResult,
  type QueryPackage,
  type RemotePackageInfo,
  type UpdateCheckResult,
  type UpdateCheckDetails,
  parseStoreUpdate,
} from "./acquisition";
