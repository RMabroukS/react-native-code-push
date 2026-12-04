import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AcquisitionClient, parseStoreUpdate } from "../../src/acquisition";
import { FakeServer } from "../helpers/fakeServer";
import { FakeNativeCodePush } from "../helpers/fakeNative";
import { Alert, Linking, Platform } from "../mocks/react-native";

// 10.0.0-alpha.3: the deployment's minimum supported binary version (CodePush Console "force update").

const server = new FakeServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

type CodePushModule = typeof import("../../src/index");

async function load(native: FakeNativeCodePush): Promise<CodePushModule> {
  vi.resetModules();
  const mod = await import("../../src/index");
  mod.default.setUpTestDependencies(null, null, native);
  return mod;
}

function nativeConfig(extra: Record<string, unknown> = {}) {
  return { appVersion: "2.3.0", clientUniqueId: "device-1", deploymentKey: "prod-key", serverUrl: server.url, ...extra };
}

const STORE_FIELDS = {
  min_app_version: "2.4.0",
  force_store_update: true,
  store_url: "https://apps.apple.com/app/id1",
  store_update_message: "Version 2.4 fixes sign-in.",
};

function serve(updateInfo: Record<string, unknown>) {
  server.handler = (req) => {
    if (req.path === "/v0.1/public/codepush/update_check") return { json: { update_info: updateInfo } };
    if (req.path === "/blobs/v2.zip") return { text: "PK..." };
    if (req.path.startsWith("/v0.1/public/codepush/report_status/")) return { text: "OK" };
    return { status: 404, text: "nope" };
  };
}

const available = () => ({
  is_available: true,
  is_mandatory: false,
  download_url: `${server.url}/blobs/v2.zip`,
  package_hash: "hash-v2",
  label: "v2",
  target_binary_range: "2.3.0",
  package_size: 5,
  description: "",
  update_app_version: false,
});

beforeEach(() => {
  server.reset();
  Platform.OS = "ios";
  Linking.opened.length = 0;
  vi.restoreAllMocks();
});

describe("parseStoreUpdate", () => {
  it("reads the server's fields (snake or camel case) and ignores malformed ones", () => {
    expect(parseStoreUpdate(STORE_FIELDS)).toEqual({
      minAppVersion: "2.4.0",
      required: true,
      storeUrl: "https://apps.apple.com/app/id1",
      message: "Version 2.4 fixes sign-in.",
    });
    expect(parseStoreUpdate({ minAppVersion: "3.0", forceStoreUpdate: false, storeUrl: null })).toEqual({ minAppVersion: "3.0", required: false, storeUrl: null, message: null });
    expect(parseStoreUpdate({ is_available: false })).toBeNull();
    expect(parseStoreUpdate({ min_app_version: 5, force_store_update: true })).toBeNull();
    expect(parseStoreUpdate({ min_app_version: "2.4.0", force_store_update: "yes" })!.required).toBe(false);
    expect(parseStoreUpdate(null)).toBeNull();
  });
});

describe("AcquisitionClient.queryUpdate", () => {
  it("returns the update and the requirement; queryUpdateWithCurrentPackage stays as before", async () => {
    serve({ ...available(), ...STORE_FIELDS });
    const client = new AcquisitionClient({ serverUrl: server.url, deploymentKey: "prod-key", appVersion: "2.3.0" });
    const details = await client.queryUpdate({ appVersion: "2.3.0" });
    expect(details.storeUpdate).toMatchObject({ minAppVersion: "2.4.0", required: true });
    expect(details.update).toMatchObject({ label: "v2", packageHash: "hash-v2" });
    const plain = await client.queryUpdateWithCurrentPackage({ appVersion: "2.3.0" });
    expect(plain).toEqual(details.update);
    expect(Object.keys(plain!)).not.toContain("storeUpdate");
  });

  it("returns the requirement without an update too", async () => {
    serve({ is_available: false, ...STORE_FIELDS });
    const client = new AcquisitionClient({ serverUrl: server.url, deploymentKey: "prod-key", appVersion: "2.3.0" });
    expect(await client.queryUpdate({ appVersion: "2.3.0" })).toEqual({ update: null, storeUpdate: expect.objectContaining({ required: true }) });
  });
});

describe("codePush.getUpdateRequirement / checkForUpdate flag", () => {
  it("resolves the requirement, or null when the deployment has none", async () => {
    serve({ is_available: false, ...STORE_FIELDS });
    const { default: CodePush } = await load(new FakeNativeCodePush(nativeConfig()));
    expect(await CodePush.getUpdateRequirement()).toEqual({ minAppVersion: "2.4.0", required: true, storeUrl: "https://apps.apple.com/app/id1", message: "Version 2.4 fixes sign-in." });
    serve({ is_available: false });
    expect(await CodePush.getUpdateRequirement("other-key")).toBeNull();
    expect(server.requests.at(-1)!.query.deployment_key).toBe("other-key");
  });

  it("flags the remote package", async () => {
    serve({ ...available(), ...STORE_FIELDS });
    const { default: CodePush } = await load(new FakeNativeCodePush(nativeConfig()));
    const update = await CodePush.checkForUpdate();
    expect(update!.storeUpdateRequired).toBe(true);
    expect(update!.storeUpdate!.minAppVersion).toBe("2.4.0");
    serve(available());
    const plain = await CodePush.checkForUpdate();
    expect(plain!.storeUpdateRequired).toBe(false);
    expect(plain!.storeUpdate).toBeNull();
  });

  it("works with a replacement acquisition client that has no queryUpdate", async () => {
    serve({ ...available(), ...STORE_FIELDS });
    const native = new FakeNativeCodePush(nativeConfig());
    vi.resetModules();
    const { default: CodePush } = await import("../../src/index");
    class Legacy {
      constructor(private config: { serverUrl: string; deploymentKey: string; appVersion: string }) {}
      queryUpdateWithCurrentPackage(p: { appVersion: string }) {
        return new AcquisitionClient(this.config).queryUpdateWithCurrentPackage(p);
      }
      reportStatusDeploy() {
        return Promise.resolve();
      }
      reportStatusDownload() {
        return Promise.resolve();
      }
    }
    CodePush.setUpTestDependencies(Legacy as never, null, native);
    const update = await CodePush.checkForUpdate();
    expect(update!.label).toBe("v2");
    expect(update!.storeUpdateRequired).toBe(false);
    expect(await CodePush.getUpdateRequirement()).toBeNull();
  });
});

describe("sync({ storeUpdatePrompt })", () => {
  it("asks for a store update instead of installing, and opens the store page", async () => {
    serve({ ...available(), ...STORE_FIELDS });
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    const alert = vi.spyOn(Alert, "alert").mockImplementation((...args: unknown[]) => {
      const buttons = args[2] as { text: string; onPress?: () => void }[];
      buttons.at(-1)!.onPress!();
    });
    const statuses: number[] = [];
    const status = await CodePush.sync({ storeUpdatePrompt: true }, (s) => statuses.push(s));
    expect(status).toBe(CodePush.SyncStatus.STORE_UPDATE_REQUIRED);
    expect(statuses).toEqual([CodePush.SyncStatus.CHECKING_FOR_UPDATE, CodePush.SyncStatus.AWAITING_USER_ACTION, CodePush.SyncStatus.STORE_UPDATE_REQUIRED]);
    const [title, message, buttons] = alert.mock.calls[0] as [string, string, { text: string }[]];
    expect(title).toBe("Update required");
    expect(message).toBe("Version 2.4 fixes sign-in."); // the admins' message beats the default
    expect(buttons.map((b) => b.text)).toEqual(["Update"]);
    expect(Linking.opened).toEqual(["https://apps.apple.com/app/id1"]);
    expect(native.downloads).toHaveLength(0);
  });

  it("uses the app's texts and an optional Later button", async () => {
    serve({ is_available: false, ...STORE_FIELDS, store_update_message: null });
    const { default: CodePush } = await load(new FakeNativeCodePush(nativeConfig()));
    const alert = vi.spyOn(Alert, "alert").mockImplementation((...args: unknown[]) => {
      (args[2] as { onPress?: () => void }[])[0]!.onPress!();
    });
    const status = await CodePush.sync({ storeUpdatePrompt: { title: "تحديث مطلوب", updateButtonLabel: "تحديث", laterButtonLabel: "لاحقًا", allowLater: true } });
    expect(status).toBe(CodePush.SyncStatus.STORE_UPDATE_REQUIRED);
    const [title, message, buttons] = alert.mock.calls[0] as [string, string, { text: string }[]];
    expect(title).toBe("تحديث مطلوب");
    expect(message).toBe(CodePush.DEFAULT_STORE_UPDATE_PROMPT.message);
    expect(buttons.map((b) => b.text)).toEqual(["لاحقًا", "تحديث"]);
    expect(Linking.opened).toEqual([]); // "Later" pressed
  });

  it("keeps the old behaviour without the option, or when the binary is supported", async () => {
    serve({ ...available(), ...STORE_FIELDS });
    const native = new FakeNativeCodePush(nativeConfig());
    const { default: CodePush } = await load(native);
    const alert = vi.spyOn(Alert, "alert");
    expect(await CodePush.sync()).toBe(CodePush.SyncStatus.UPDATE_INSTALLED);
    expect(alert).not.toHaveBeenCalled();

    serve({ ...available(), ...STORE_FIELDS, force_store_update: false });
    const native2 = new FakeNativeCodePush(nativeConfig({ appVersion: "2.4.0" }));
    const second = await load(native2);
    expect(await second.default.sync({ storeUpdatePrompt: true })).toBe(second.default.SyncStatus.UPDATE_INSTALLED);
    expect(alert).not.toHaveBeenCalled();
  });
});
