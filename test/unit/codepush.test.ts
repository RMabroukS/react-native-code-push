import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeServer } from "../helpers/fakeServer";
import { FakeNativeCodePush } from "../helpers/fakeNative";
import { Platform, __setAppState } from "../mocks/react-native";

const server = new FakeServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

type CodePushModule = typeof import("../../src/index");

/** Fresh module instance per test (CodePush keeps module-level state, like on a device). */
async function load(native: FakeNativeCodePush): Promise<CodePushModule> {
  vi.resetModules();
  const mod = await import("../../src/index");
  mod.default.setUpTestDependencies(null, null, native);
  return mod;
}

function nativeConfig(extra: Record<string, unknown> = {}) {
  return {
    appVersion: "1.0.0",
    clientUniqueId: "device-1",
    deploymentKey: "staging-key",
    serverUrl: server.url,
    ...extra,
  };
}

const availableUpdate = {
  update_info: {
    is_available: true,
    is_mandatory: false,
    download_url: "", // filled in beforeEach
    package_hash: "hash-v2",
    label: "v2",
    target_binary_range: "1.0.0",
    package_size: 5,
    description: "second release",
    update_app_version: false,
  },
};

beforeEach(() => {
  server.reset();
  Platform.OS = "android";
  availableUpdate.update_info.download_url = `${server.url}/blobs/v2.zip`;
  server.handler = (req) => {
    if (req.path === "/v0.1/public/codepush/update_check") return { json: availableUpdate };
    if (req.path === "/blobs/v2.zip") return { text: "PK..." };
    if (req.path.startsWith("/v0.1/public/codepush/report_status/")) return { text: "OK" };
    return { status: 404, text: "nope" };
  };
});

describe("checkForUpdate", () => {
  it("queries with the app version only when nothing is installed (Android)", async () => {
    const native = new FakeNativeCodePush(nativeConfig({ packageHash: "binary-hash" }));
    const { default: CodePush } = await load(native);
    const update = await CodePush.checkForUpdate();
    expect(update).not.toBeNull();
    expect(update!.label).toBe("v2");
    expect(update!.deploymentKey).toBe("staging-key");
    expect(update!.failedInstall).toBe(false);
    expect(typeof update!.download).toBe("function");
    const q = server.requests[0].query;
    expect(q).toMatchObject({ deployment_key: "staging-key", app_version: "1.0.0", client_unique_id: "device-1" });
    expect(q.package_hash).toBeUndefined(); // Android does not send the binary hash
  });

  it("sends the binary hash on iOS and returns null when the update equals the binary", async () => {
    Platform.OS = "ios";
    const native = new FakeNativeCodePush(nativeConfig({ packageHash: "hash-v2" }));
    const { default: CodePush } = await load(native);
    expect(await CodePush.checkForUpdate()).toBeNull();
    expect(server.requests[0].query.package_hash).toBe("hash-v2");
  });

  it("sends the installed package (hash + label) and honours a deployment key override", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.currentPackage = { packageHash: "hash-v1", label: "v1", appVersion: "1.0.0", deploymentKey: "staging-key" };
    const { default: CodePush } = await load(native);
    const update = await CodePush.checkForUpdate("production-key");
    expect(server.requests[0].query).toMatchObject({ deployment_key: "production-key", package_hash: "hash-v1", label: "v1" });
    expect(update!.deploymentKey).toBe("production-key");
  });

  it("returns null when the server offers the hash that is already installed", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.currentPackage = { packageHash: "hash-v2", label: "v2", appVersion: "1.0.0" };
    const { default: CodePush } = await load(native);
    expect(await CodePush.checkForUpdate()).toBeNull();
  });

  it("calls the binary-mismatch callback", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false, update_app_version: true, target_binary_range: "2.0.0" } } });
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    const mismatch = vi.fn();
    expect(await CodePush.checkForUpdate(null as unknown as string, mismatch)).toBeNull();
    expect(mismatch).toHaveBeenCalledWith({ updateAppVersion: true, appVersion: "2.0.0" });
  });

  it("fails clearly when no server URL is configured", async () => {
    const native = new FakeNativeCodePush(nativeConfig({ serverUrl: null }));
    const { default: CodePush } = await load(native);
    await expect(CodePush.checkForUpdate()).rejects.toThrow(/server URL is not configured/);
  });
});

describe("download / install", () => {
  it("downloads through the native module, reports the download, forwards progress", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    const update = await CodePush.checkForUpdate();
    const progress = vi.fn();
    const local = await update!.download(progress);
    expect(native.downloads).toHaveLength(1);
    expect(native.downloads[0]).toMatchObject({ packageHash: "hash-v2", downloadUrl: `${server.url}/blobs/v2.zip` });
    expect(progress).toHaveBeenLastCalledWith({ totalBytes: 5, receivedBytes: 5 });
    expect(typeof local.install).toBe("function");

    await vi.waitFor(() => expect(server.requests.some((r) => r.path.endsWith("/report_status/download"))).toBe(true));
    const report = server.requests.find((r) => r.path.endsWith("/report_status/download"))!;
    expect(report.body).toEqual({ client_unique_id: "device-1", deployment_key: "staging-key", label: "v2" });

    await local.install(CodePush.InstallMode.ON_NEXT_RESUME, 10);
    expect(native.installs[0]).toMatchObject({ installMode: 2, minimumBackgroundDuration: 10 });
    expect(local.isPending).toBe(true);
    expect(native.restarts).toEqual([]);
  });

  it("restarts immediately for InstallMode.IMMEDIATE", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    const local = await (await CodePush.checkForUpdate())!.download();
    await local.install(CodePush.InstallMode.IMMEDIATE);
    expect(native.restarts).toEqual([false]);
  });
});

describe("sync", () => {
  it("checks, downloads and installs (ON_NEXT_RESTART), reporting statuses in order", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush, SyncStatus } = await load(native);
    const statuses: number[] = [];
    const result = await CodePush.sync({}, (s) => statuses.push(s));
    expect(result).toBe(SyncStatus.UPDATE_INSTALLED);
    expect(statuses).toEqual([
      SyncStatus.CHECKING_FOR_UPDATE,
      SyncStatus.DOWNLOADING_PACKAGE,
      SyncStatus.INSTALLING_UPDATE,
      SyncStatus.UPDATE_INSTALLED,
    ]);
    expect(native.installs[0].installMode).toBe(CodePush.InstallMode.ON_NEXT_RESTART);
    expect(native.currentPackage!.packageHash).toBe("hash-v2");
  });

  it("uses mandatoryInstallMode for mandatory updates", async () => {
    availableUpdate.update_info.is_mandatory = true;
    try {
      const native = new FakeNativeCodePush(nativeConfig());
      const { default: CodePush } = await load(native);
      await CodePush.sync({ mandatoryInstallMode: CodePush.InstallMode.ON_NEXT_SUSPEND });
      expect(native.installs[0].installMode).toBe(CodePush.InstallMode.ON_NEXT_SUSPEND);
    } finally {
      availableUpdate.update_info.is_mandatory = false;
    }
  });

  it("returns UP_TO_DATE when there is no update", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false } } });
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush, SyncStatus } = await load(native);
    expect(await CodePush.sync()).toBe(SyncStatus.UP_TO_DATE);
  });

  it("ignores a previously failed (rolled back) update by default", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.failedHashes.add("hash-v2");
    const { default: CodePush, SyncStatus } = await load(native);
    expect(await CodePush.sync()).toBe(SyncStatus.UP_TO_DATE);
    expect(native.downloads).toHaveLength(0);
  });

  it("retries a rolled back update when rollbackRetryOptions allow it", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.failedHashes.add("hash-v2");
    native.rollbackInfo = { packageHash: "hash-v2", time: Date.now() - 2 * 3600 * 1000, count: 1 };
    const { default: CodePush, SyncStatus } = await load(native);
    expect(await CodePush.sync({ rollbackRetryOptions: { delayInHours: 1, maxRetryAttempts: 1 } })).toBe(SyncStatus.UPDATE_INSTALLED);
  });

  it("returns SYNC_IN_PROGRESS for a concurrent sync", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush, SyncStatus } = await load(native);
    const first = CodePush.sync();
    expect(await CodePush.sync()).toBe(SyncStatus.SYNC_IN_PROGRESS);
    expect(await first).toBe(SyncStatus.UPDATE_INSTALLED);
  });

  it("reports UNKNOWN_ERROR and rejects when the server fails", async () => {
    server.handler = () => ({ status: 500, text: "boom" });
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush, SyncStatus } = await load(native);
    const statuses: number[] = [];
    await expect(CodePush.sync({}, (s) => statuses.push(s))).rejects.toThrow("500: boom");
    expect(statuses.at(-1)).toBe(SyncStatus.UNKNOWN_ERROR);
  });
});

describe("notifyAppReady / status reports", () => {
  it("reports a successful deployment to report_status/deploy and records it natively", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.statusReports.push({
      status: "DeploymentSucceeded",
      package: { label: "v2", appVersion: "1.0.0", deploymentKey: "staging-key", packageHash: "hash-v2" },
      previousLabelOrAppVersion: "v1",
      previousDeploymentKey: "staging-key",
    });
    const { default: CodePush } = await load(native);
    const report = await CodePush.notifyAppReady();
    expect(report).toMatchObject({ status: "DeploymentSucceeded" });
    await vi.waitFor(() => expect(native.recorded).toHaveLength(1));
    const req = server.requests.find((r) => r.path.endsWith("/report_status/deploy"))!;
    expect(req.body).toEqual({
      app_version: "1.0.0",
      deployment_key: "staging-key",
      client_unique_id: "device-1",
      label: "v2",
      status: "DeploymentSucceeded",
      previous_label_or_app_version: "v1",
      previous_deployment_key: "staging-key",
    });
    // Only once per JS lifetime
    await CodePush.notifyApplicationReady();
    expect(server.requests.filter((r) => r.path.endsWith("/report_status/deploy"))).toHaveLength(1);
  });

  it("reports a rollback and stores the rollback info", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.statusReports.push({
      status: "DeploymentFailed",
      package: { label: "v3", appVersion: "1.0.0", deploymentKey: "staging-key", packageHash: "hash-v3" },
    });
    const { default: CodePush } = await load(native);
    await CodePush.notifyAppReady();
    await vi.waitFor(() => expect(native.recorded).toHaveLength(1));
    expect(native.rollbackInfo).toMatchObject({ packageHash: "hash-v3" });
    expect(server.requests.find((r) => r.path.endsWith("/report_status/deploy"))!.body).toMatchObject({ status: "DeploymentFailed", label: "v3" });
  });

  it("reports a binary update (no package)", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    native.statusReports.push({ appVersion: "1.0.0", previousLabelOrAppVersion: "0.9.0" });
    const { default: CodePush } = await load(native);
    await CodePush.notifyAppReady();
    await vi.waitFor(() => expect(native.recorded).toHaveLength(1));
    expect(server.requests.find((r) => r.path.endsWith("/report_status/deploy"))!.body).toEqual({
      app_version: "1.0.0",
      deployment_key: "staging-key",
      client_unique_id: "device-1",
      previous_label_or_app_version: "0.9.0",
      previous_deployment_key: "staging-key", // defaults to the current key, as in microsoft/react-native-code-push
    });
  });

  it("saves the report for retry when the server is down and retries on resume", async () => {
    let fail = true;
    server.handler = () => (fail ? { status: 503, text: "down" } : { text: "OK" });
    const native = new FakeNativeCodePush(nativeConfig());
    const report = { status: "DeploymentSucceeded", package: { label: "v2", appVersion: "1.0.0", deploymentKey: "staging-key", packageHash: "h" } };
    native.statusReports.push(report);
    const { default: CodePush } = await load(native);
    await CodePush.notifyAppReady();
    await vi.waitFor(() => expect(native.savedForRetry).toHaveLength(1));

    fail = false;
    native.statusReports.push(report); // native returns the saved report on the next call
    __setAppState("active");
    await vi.waitFor(() => expect(native.recorded).toHaveLength(1));
  });
});

describe("public API surface", () => {
  it("keeps the react-native-code-push exports", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    for (const name of [
      "checkForUpdate",
      "getUpdateRequirement",
      "getConfiguration",
      "getCurrentPackage",
      "getUpdateMetadata",
      "notifyAppReady",
      "notifyApplicationReady",
      "restartApp",
      "sync",
      "allowRestart",
      "disallowRestart",
      "clearUpdates",
      "setUpTestDependencies",
      "log",
    ]) {
      expect(typeof (CodePush as unknown as Record<string, unknown>)[name]).toBe("function");
    }
    expect(CodePush.InstallMode).toMatchObject({ IMMEDIATE: 0, ON_NEXT_RESTART: 1, ON_NEXT_RESUME: 2, ON_NEXT_SUSPEND: 3 });
    expect(CodePush.SyncStatus).toMatchObject({ UP_TO_DATE: 0, UPDATE_INSTALLED: 1, UPDATE_IGNORED: 2, UNKNOWN_ERROR: 3, SYNC_IN_PROGRESS: 4, CHECKING_FOR_UPDATE: 5, AWAITING_USER_ACTION: 6, DOWNLOADING_PACKAGE: 7, INSTALLING_UPDATE: 8, STORE_UPDATE_REQUIRED: 9 });
    expect(CodePush.CheckFrequency).toMatchObject({ ON_APP_START: 0, ON_APP_RESUME: 1, MANUAL: 2 });
    expect(CodePush.UpdateState).toMatchObject({ RUNNING: 0, PENDING: 1, LATEST: 2 });
    expect(CodePush.DeploymentStatus).toEqual({ FAILED: "DeploymentFailed", SUCCEEDED: "DeploymentSucceeded" });
    expect(CodePush.DEFAULT_UPDATE_DIALOG.title).toBe("Update available");
    expect(CodePush.DEFAULT_ROLLBACK_RETRY_OPTIONS).toEqual({ delayInHours: 24, maxRetryAttempts: 1 });

    await CodePush.disallowRestart();
    expect(native.allowed).toBe(false);
    await CodePush.allowRestart();
    expect(native.allowed).toBe(true);
    await CodePush.restartApp(true);
    expect(native.restarts).toEqual([true]);
  });

  it("codePush() works as HOC and as decorator factory", async () => {
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    const React = await import("react");
    function App() {
      return null;
    }
    (App as unknown as { someStatic: number }).someStatic = 42;
    const Wrapped = CodePush(App);
    expect((Wrapped as unknown as { someStatic: number }).someStatic).toBe(42); // statics hoisted
    const Decorated = CodePush({ checkFrequency: CodePush.CheckFrequency.MANUAL })(App);
    expect(typeof Decorated).toBe("function");
    expect(React.isValidElement(React.createElement(Wrapped))).toBe(true);
  });
});
