import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AcquisitionClient, CodePushHttpError, queryStringify } from "../../src/acquisition";
import { PLUGIN_NAME, PLUGIN_VERSION } from "../../src/version";
import { FakeServer } from "../helpers/fakeServer";

const server = new FakeServer();

beforeAll(() => server.start());
afterAll(() => server.stop());
beforeEach(() => server.reset());

function client(overrides: Partial<ConstructorParameters<typeof AcquisitionClient>[0]> = {}, timeoutMs?: number) {
  return new AcquisitionClient(
    {
      serverUrl: server.url,
      deploymentKey: "dep-key-1",
      appVersion: "1.0.0",
      clientUniqueId: "client-1",
      ...overrides,
    },
    { timeoutMs },
  );
}

describe("queryStringify", () => {
  it("skips null/undefined and encodes values", () => {
    expect(queryStringify({ a: "x y", b: undefined, c: null, d: false, e: "ä/&" })).toBe("a=x%20y&d=false&e=%C3%A4%2F%26");
  });
});

describe("AcquisitionClient.queryUpdateWithCurrentPackage", () => {
  it("sends the update_check request in the code-push 4.x format", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false } } });
    await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0", packageHash: "hash-1", label: "v1" });

    expect(server.requests).toHaveLength(1);
    const req = server.requests[0];
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/v0.1/public/codepush/update_check");
    expect(req.query).toEqual({
      deployment_key: "dep-key-1",
      app_version: "1.0.0",
      package_hash: "hash-1",
      label: "v1",
      client_unique_id: "client-1",
    });
    expect(req.headers["x-codepush-plugin-name"]).toBe(PLUGIN_NAME);
    expect(req.headers["x-codepush-plugin-version"]).toBe(PLUGIN_VERSION);
    expect(req.headers["x-codepush-sdk-version"]).toBe(PLUGIN_VERSION);
    expect(req.headers["accept"]).toBe("application/json");
  });

  it("handles a server URL with or without a trailing slash and sends is_companion", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false } } });
    await client({ serverUrl: server.url + "/", ignoreAppVersion: true }).queryUpdateWithCurrentPackage({ appVersion: "2.0" });
    expect(server.requests[0].path).toBe("/v0.1/public/codepush/update_check");
    expect(server.requests[0].query.is_companion).toBe("true");
    expect(server.requests[0].query.package_hash).toBeUndefined();
  });

  it("maps an available update to a remote package", async () => {
    server.handler = () => ({
      json: {
        update_info: {
          is_available: true,
          is_mandatory: true,
          download_url: "http://blobs/abc",
          package_hash: "hash-2",
          label: "v2",
          target_binary_range: "1.0.0",
          package_size: 1234,
          description: "Fixes",
          update_app_version: false,
          should_run_binary_version: false,
        },
      },
    });
    const update = await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0" });
    expect(update).toEqual({
      deploymentKey: "dep-key-1",
      description: "Fixes",
      label: "v2",
      appVersion: "1.0.0",
      isMandatory: true,
      packageHash: "hash-2",
      packageSize: 1234,
      downloadUrl: "http://blobs/abc",
    });
  });

  it("returns null when no update is available or update_info is missing", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false, should_run_binary_version: true } } });
    expect(await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0" })).toBeNull();
    server.handler = () => ({ json: {} });
    expect(await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0" })).toBeNull();
  });

  it("reports a binary version mismatch", async () => {
    server.handler = () => ({ json: { update_info: { is_available: false, update_app_version: true, target_binary_range: "2.0.0" } } });
    expect(await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0" })).toEqual({ updateAppVersion: true, appVersion: "2.0.0" });
  });

  it("throws CodePushHttpError with the status code on HTTP errors", async () => {
    server.handler = () => ({ status: 400, text: "An update check must include a valid deployment key" });
    const error = await client().queryUpdateWithCurrentPackage({ appVersion: "1.0.0" }).catch((e) => e);
    expect(error).toBeInstanceOf(CodePushHttpError);
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("400: An update check must include a valid deployment key");
  });

  it("throws on network errors and timeouts with statusCode 0", async () => {
    const unreachable = new AcquisitionClient({ serverUrl: "http://127.0.0.1:1", deploymentKey: "k", appVersion: "1.0.0" });
    const netError = await unreachable.queryUpdateWithCurrentPackage({ appVersion: "1.0.0" }).catch((e) => e);
    expect(netError).toBeInstanceOf(CodePushHttpError);
    expect(netError.statusCode).toBe(0);

    server.handler = () => ({ json: { update_info: {} }, delayMs: 500 });
    const timeout = await client({}, 100).queryUpdateWithCurrentPackage({ appVersion: "1.0.0" }).catch((e) => e);
    expect(timeout).toBeInstanceOf(CodePushHttpError);
    expect(timeout.message).toContain("timed out after 100 ms");
  });

  it("rejects an invalid package and a missing server URL", async () => {
    await expect(client().queryUpdateWithCurrentPackage({ appVersion: "" })).rejects.toThrow("incorrect package");
    expect(() => new AcquisitionClient({ serverUrl: "", deploymentKey: "k", appVersion: "1" })).toThrow(/server URL is not configured/);
  });
});

describe("AcquisitionClient.reportStatusDeploy / reportStatusDownload", () => {
  it("posts a deploy report for a CodePush package", async () => {
    server.handler = () => ({ status: 200, text: "OK" });
    await client().reportStatusDeploy({ label: "v3", appVersion: "1.0.0" }, "DeploymentSucceeded", "v2", "old-key");
    const req = server.requests[0];
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/v0.1/public/codepush/report_status/deploy");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toEqual({
      app_version: "1.0.0",
      deployment_key: "dep-key-1",
      client_unique_id: "client-1",
      label: "v3",
      status: "DeploymentSucceeded",
      previous_label_or_app_version: "v2",
      previous_deployment_key: "old-key",
    });
  });

  it("posts a binary (no package) deploy report", async () => {
    server.handler = () => ({ status: 200, text: "OK" });
    await client({ clientUniqueId: undefined }).reportStatusDeploy(null, null, "0.9.0", null);
    expect(server.requests[0].body).toEqual({
      app_version: "1.0.0",
      deployment_key: "dep-key-1",
      previous_label_or_app_version: "0.9.0",
    });
  });

  it("rejects a package report without a valid status (no request sent)", async () => {
    await expect(client().reportStatusDeploy({ label: "v3", appVersion: "1.0.0" }, null)).rejects.toThrow("Missing status argument.");
    await expect(client().reportStatusDeploy({ label: "v3", appVersion: "1.0.0" }, "Weird")).rejects.toThrow('Unrecognized status "Weird".');
    expect(server.requests).toHaveLength(0);
  });

  it("posts a download report", async () => {
    server.handler = () => ({ status: 200, text: "OK" });
    await client().reportStatusDownload({ label: "v3" });
    expect(server.requests[0].path).toBe("/v0.1/public/codepush/report_status/download");
    expect(server.requests[0].body).toEqual({ client_unique_id: "client-1", deployment_key: "dep-key-1", label: "v3" });
  });

  it("surfaces server errors from report_status", async () => {
    server.handler = () => ({ status: 400, text: "A download status report must contain a valid deploymentKey and package label." });
    await expect(client().reportStatusDownload({ label: "" })).rejects.toMatchObject({ statusCode: 400 });
  });
});
