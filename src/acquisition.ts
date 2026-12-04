/**
 * Minimal acquisition client for code-push-server (replaces the `code-push` npm package's
 * AcquisitionManager). It speaks the same protocol as code-push 4.x:
 *
 *   GET  {serverUrl}/v0.1/public/codepush/update_check?deployment_key=&app_version=&package_hash=&is_companion=&label=&client_unique_id=
 *        -> 200 { "update_info": { "is_available", "download_url", "package_hash", "label",
 *                                  "target_binary_range", "is_mandatory", "package_size",
 *                                  "description", "update_app_version", "should_run_binary_version" } }
 *   POST {serverUrl}/v0.1/public/codepush/report_status/deploy
 *        { app_version, deployment_key, client_unique_id?, label?, status?,
 *          previous_label_or_app_version?, previous_deployment_key? }
 *   POST {serverUrl}/v0.1/public/codepush/report_status/download
 *        { client_unique_id, deployment_key, label }
 *
 * Field names were checked against the CodePush Console server
 * (apps/server/script/routes/acquisition.ts), which also accepts the camelCase forms.
 *
 * SDK protocol v1 (CodePush Console Phase 2 wave 3, docs/phase-2.md "SDK protocol v1"), all
 * optional and additive (servers that do not know them ignore them):
 *
 *   update_check gains  segment_protocol=1, platform, os_version, device_model, country, locale,
 *                       attrs (JSON text of the custom segment attributes)
 *   POST {serverUrl}/v0.1/public/codepush/report_events
 *        { protocol: 1, deployment_key, client_unique_id, app_version, label, platform, os_version,
 *          device_model, sdk_version, sessions: [...], errors: [...] }   -> 202
 *
 * Minimum supported version (CodePush Console, 10.0.0-alpha.3), optional fields of update_info
 * that are present only when the deployment has a minimum set (older servers never send them):
 *
 *   min_app_version (string), force_store_update (boolean: this binary is below it),
 *   store_url (string | null, for the platform the check sent), store_update_message (string | null)
 */
import { DeploymentStatus } from "./constants";
import { PLUGIN_NAME, PLUGIN_VERSION } from "./version";

export const PUBLIC_PREFIX = "v0.1/public/codepush/";

export interface AcquisitionConfig {
  serverUrl: string;
  deploymentKey: string;
  appVersion: string;
  clientUniqueId?: string;
  /** Sent as is_companion: ask the server to ignore the binary version. */
  ignoreAppVersion?: boolean;
  /** Device attributes for segment targeting (SDK protocol v1). Omitted fields are not sent. */
  deviceContext?: DeviceContext;
}

/** Update-check parameters of SDK protocol v1 (no device identifiers). */
export interface DeviceContext {
  platform?: string;
  osVersion?: string;
  deviceModel?: string;
  /** ISO 3166-1 alpha-2 region of the device's locale settings. */
  country?: string;
  /** BCP 47 locale tag. */
  locale?: string;
  /** JSON text of the custom attributes (codePush.setAttributes). */
  attrs?: string;
}

export const SEGMENT_PROTOCOL_VERSION = 1;
export const EVENTS_PROTOCOL_VERSION = 1;

/** Result of POST report_events: HTTP status (0 = network error / timeout) and Retry-After. */
export interface ReportEventsResult {
  status: number;
  retryAfterMs?: number;
}

export interface AcquisitionOptions {
  /** fetch implementation (defaults to the global fetch). */
  fetch?: typeof fetch;
  /** Request timeout in ms (default 30000; 0 disables the timeout). */
  timeoutMs?: number;
}

/** The package fields sent with an update check. */
export interface QueryPackage {
  appVersion: string;
  packageHash?: string;
  label?: string;
}

/** An update offered by the server (before the download/install mixins are added). */
export interface RemotePackageInfo {
  deploymentKey: string;
  description: string;
  label: string;
  appVersion: string;
  isMandatory: boolean;
  packageHash: string;
  packageSize: number;
  downloadUrl: string;
}

/** Returned when the latest release targets a different binary version. */
export interface BinaryVersionMismatch {
  updateAppVersion: true;
  appVersion: string;
}

export type UpdateCheckResult = RemotePackageInfo | BinaryVersionMismatch | null;

/**
 * The deployment's minimum supported binary version, as the server sent it with the update check
 * (null when none is set or the server does not support it).
 */
export interface StoreUpdateRequirement {
  /** The lowest binary version the deployment supports, e.g. "2.4.0". */
  minAppVersion: string;
  /** True when this binary (app_version of the check) is below it: the user must update from the store. */
  required: boolean;
  /** Store page for this platform, if the server has one. */
  storeUrl: string | null;
  /** Text set by the app's admins, if any. */
  message: string | null;
}

/** queryUpdate(): the update check answer plus the store-update requirement. */
export interface UpdateCheckDetails {
  update: UpdateCheckResult;
  storeUpdate: StoreUpdateRequirement | null;
}

export class CodePushHttpError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "CodePushHttpError";
    this.statusCode = statusCode;
  }
}

export class CodePushDeployStatusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodePushDeployStatusError";
  }
}

export class CodePushPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodePushPackageError";
  }
}

interface UpdateInfoResponse {
  is_available?: boolean;
  update_app_version?: boolean;
  should_run_binary_version?: boolean;
  download_url?: string;
  package_hash?: string;
  label?: string;
  target_binary_range?: string;
  app_version?: string;
  is_mandatory?: boolean;
  package_size?: number;
  description?: string;
  min_app_version?: string;
  force_store_update?: boolean;
  store_url?: string | null;
  store_update_message?: string | null;
}

/** The store-update fields of update_info, or null (absent, or malformed: never throws). */
export function parseStoreUpdate(updateInfo: unknown): StoreUpdateRequirement | null {
  if (!updateInfo || typeof updateInfo !== "object") return null;
  const info = updateInfo as Record<string, unknown>;
  const min = info.min_app_version ?? info.minAppVersion;
  if (typeof min !== "string" || !min) return null;
  const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
  return {
    minAppVersion: min,
    required: (info.force_store_update ?? info.forceStoreUpdate) === true,
    storeUrl: text(info.store_url ?? info.storeUrl),
    message: text(info.store_update_message ?? info.storeUpdateMessage),
  };
}

export function queryStringify(params: Record<string, unknown>): string {
  return Object.keys(params)
    .filter((key) => params[key] !== null && params[key] !== undefined)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
    .join("&");
}

/** Update-check query parameters for the device context (only the fields that are set). */
export function deviceContextParams(context?: DeviceContext): Record<string, unknown> {
  if (!context) return {};
  const nonEmpty = (v?: string) => (typeof v === "string" && v.length > 0 ? v : undefined);
  return {
    segment_protocol: SEGMENT_PROTOCOL_VERSION,
    platform: nonEmpty(context.platform),
    os_version: nonEmpty(context.osVersion),
    device_model: nonEmpty(context.deviceModel),
    country: context.country && /^[A-Za-z]{2}$/.test(context.country) ? context.country.toUpperCase() : undefined,
    locale: nonEmpty(context.locale),
    attrs: nonEmpty(context.attrs),
  };
}

export class AcquisitionClient {
  private readonly serverUrl: string;
  private readonly deploymentKey: string;
  private readonly appVersion: string;
  private readonly clientUniqueId?: string;
  private readonly ignoreAppVersion?: boolean;
  private readonly deviceContext?: DeviceContext;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: AcquisitionConfig, options: AcquisitionOptions = {}) {
    if (!config.serverUrl) {
      throw new Error(
        "CodePush server URL is not configured. Set CodePushServerURL in Info.plist (iOS) or the " +
          "CodePushServerUrl string resource (Android).",
      );
    }
    this.serverUrl = config.serverUrl.endsWith("/") ? config.serverUrl : `${config.serverUrl}/`;
    this.deploymentKey = config.deploymentKey;
    this.appVersion = config.appVersion;
    this.clientUniqueId = config.clientUniqueId;
    this.ignoreAppVersion = config.ignoreAppVersion;
    this.deviceContext = config.deviceContext;
    const globalFetch: typeof fetch | undefined = typeof fetch === "function" ? fetch : undefined;
    const fetchImpl = options.fetch ?? globalFetch;
    if (!fetchImpl) {
      throw new Error("No fetch implementation available.");
    }
    this.fetchImpl = fetchImpl;
    this.timeoutMs = options.timeoutMs ?? 30000;
  }

  /** Asks the server whether there is an update for the given (currently running) package. */
  async queryUpdateWithCurrentPackage(currentPackage: QueryPackage): Promise<UpdateCheckResult> {
    return (await this.queryUpdate(currentPackage)).update;
  }

  /**
   * Same request as queryUpdateWithCurrentPackage, also returning the deployment's minimum
   * supported version (10.0.0-alpha.3).
   */
  async queryUpdate(currentPackage: QueryPackage): Promise<UpdateCheckDetails> {
    if (!currentPackage || !currentPackage.appVersion) {
      throw new CodePushPackageError("Calling common acquisition SDK with incorrect package");
    }

    const query = queryStringify({
      deployment_key: this.deploymentKey,
      app_version: currentPackage.appVersion,
      package_hash: currentPackage.packageHash,
      is_companion: this.ignoreAppVersion,
      label: currentPackage.label,
      client_unique_id: this.clientUniqueId,
      ...deviceContextParams(this.deviceContext),
    });
    const url = `${this.serverUrl}${PUBLIC_PREFIX}update_check?${query}`;
    const body = await this.request("GET", url);

    let updateInfo: UpdateInfoResponse | undefined;
    try {
      updateInfo = (JSON.parse(body) as { update_info?: UpdateInfoResponse }).update_info;
    } catch {
      throw new CodePushHttpError(`Invalid update check response from ${url}: ${body.slice(0, 200)}`, 200);
    }

    const storeUpdate = parseStoreUpdate(updateInfo);
    if (!updateInfo) {
      return { update: null, storeUpdate };
    } else if (updateInfo.update_app_version) {
      return { update: { updateAppVersion: true, appVersion: updateInfo.target_binary_range ?? updateInfo.app_version ?? "" }, storeUpdate };
    } else if (!updateInfo.is_available) {
      return { update: null, storeUpdate };
    }

    const update: RemotePackageInfo = {
      deploymentKey: this.deploymentKey,
      description: updateInfo.description ?? "",
      label: updateInfo.label ?? "",
      appVersion: updateInfo.target_binary_range ?? updateInfo.app_version ?? currentPackage.appVersion,
      isMandatory: !!updateInfo.is_mandatory,
      packageHash: updateInfo.package_hash ?? "",
      packageSize: updateInfo.package_size ?? 0,
      downloadUrl: updateInfo.download_url ?? "",
    };
    return { update, storeUpdate };
  }

  /**
   * Reports an install (status = DeploymentSucceeded/DeploymentFailed for a CodePush package) or a
   * binary update (deployedPackage = null).
   */
  async reportStatusDeploy(
    deployedPackage?: { label: string; appVersion: string } | null,
    status?: DeploymentStatus | string | null,
    previousLabelOrAppVersion?: string | null,
    previousDeploymentKey?: string | null,
  ): Promise<void> {
    const body: Record<string, unknown> = {
      app_version: this.appVersion,
      deployment_key: this.deploymentKey,
    };
    if (this.clientUniqueId) {
      body.client_unique_id = this.clientUniqueId;
    }
    if (deployedPackage) {
      body.label = deployedPackage.label;
      body.app_version = deployedPackage.appVersion;
      if (status !== DeploymentStatus.SUCCEEDED && status !== DeploymentStatus.FAILED) {
        throw new CodePushDeployStatusError(status ? `Unrecognized status "${status}".` : "Missing status argument.");
      }
      body.status = status;
    }
    if (previousLabelOrAppVersion) {
      body.previous_label_or_app_version = previousLabelOrAppVersion;
    }
    if (previousDeploymentKey) {
      body.previous_deployment_key = previousDeploymentKey;
    }

    await this.request("POST", `${this.serverUrl}${PUBLIC_PREFIX}report_status/deploy`, body);
  }

  /** Reports that a package was downloaded. */
  async reportStatusDownload(downloadedPackage: { label: string }): Promise<void> {
    const body = {
      client_unique_id: this.clientUniqueId,
      deployment_key: this.deploymentKey,
      label: downloadedPackage.label,
    };
    await this.request("POST", `${this.serverUrl}${PUBLIC_PREFIX}report_status/download`, body);
  }

  /**
   * Sends a batch of sessions/errors (SDK protocol v1). Never throws: returns the HTTP status (0 for
   * a network error or timeout) and the Retry-After delay of a 429.
   */
  async reportEvents(body: Record<string, unknown>): Promise<ReportEventsResult> {
    const url = `${this.serverUrl}${PUBLIC_PREFIX}report_events`;
    const controller = this.timeoutMs > 0 && typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      });
      let retryAfterMs: number | undefined;
      const retryAfter = response.headers?.get?.("Retry-After");
      if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
        retryAfterMs = Number(retryAfter.trim()) * 1000;
      }
      try {
        await response.text();
      } catch {
        // body is not needed
      }
      return { status: response.status, retryAfterMs };
    } catch {
      return { status: 0 };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private headers(): Record<string, string> {
    return {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-CodePush-Plugin-Name": PLUGIN_NAME,
      "X-CodePush-Plugin-Version": PLUGIN_VERSION,
      // The server only records metrics in the current format for SDK versions >= 1.5.2-beta.
      "X-CodePush-SDK-Version": PLUGIN_VERSION,
    };
  }

  private async request(method: "GET" | "POST", url: string, body?: Record<string, unknown>): Promise<string> {
    const headers = this.headers();

    const controller = this.timeoutMs > 0 && typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined,
      });
    } catch (error) {
      const reason = controller?.signal.aborted ? `timed out after ${this.timeoutMs} ms` : String((error as Error)?.message ?? error);
      throw new CodePushHttpError(
        `Couldn't send request to ${url} (${reason}). Please check your internet connection and the CodePush server URL.`,
        0,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    const text = await response.text();
    if (response.status < 200 || response.status >= 300) {
      throw new CodePushHttpError(`${response.status}: ${text}`, response.status);
    }
    return text;
  }
}
