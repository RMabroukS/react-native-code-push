import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeServer } from "../helpers/fakeServer";

const require = createRequire(import.meta.url);
const cli = require("../../scripts/codepush-sourcemap.js");

const server = new FakeServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

function tmpFile(name: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rncp-sm-"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

describe("codepush-sourcemap upload", () => {
  it("PUTs the map as JSON to the release's sourcemap route", async () => {
    server.handler = () => ({ status: 201, json: { sourceMap: { label: "v7", size: 99, sources: 2, hasSourcesContent: false } } });
    const map = JSON.stringify({ version: 3, sources: ["a.js", "b.js"], names: [], mappings: "AAAA" });
    const file = tmpFile("index.android.bundle.map", map);
    const result = await cli.upload({ server: `${server.url}/`, accessKey: "key-1", app: "My App", deployment: "Production", label: "v7", sourcemap: file });
    expect(result).toMatchObject({ label: "v7", sources: 2 });
    const req = server.requests[0];
    expect(req.method).toBe("PUT");
    expect(req.path).toBe("/apps/My%20App/deployments/Production/releases/v7/sourcemap");
    expect(req.headers.authorization).toBe("Bearer key-1");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toEqual(JSON.parse(map));
  });

  it("refuses what the server would refuse, and reports server errors", async () => {
    const index = tmpFile("index.map", JSON.stringify({ version: 3, sections: [], mappings: "" }));
    await expect(cli.upload({ server: server.url, accessKey: "k", app: "a", deployment: "d", label: "v1", sourcemap: index })).rejects.toThrow(/Index source maps/);
    const notMap = tmpFile("x.map", "{}");
    await expect(cli.upload({ server: server.url, accessKey: "k", app: "a", deployment: "d", label: "v1", sourcemap: notMap })).rejects.toThrow(/version 3/);
    await expect(cli.upload({ app: "a", deployment: "d", label: "v1", sourcemap: notMap, server: "", accessKey: "" })).rejects.toThrow(/CODEPUSH_SERVER_URL/);

    server.handler = () => ({ status: 404, json: { error: "release_not_found" } });
    const ok = tmpFile("ok.map", JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }));
    await expect(cli.upload({ server: server.url, accessKey: "k", app: "a", deployment: "d", label: "v9", sourcemap: ok })).rejects.toThrow(/404/);
  });

  it("parses arguments", () => {
    expect(cli.parseArgs(["upload", "--app", "A", "--access-key", "k", "--dry"])).toEqual({ _: ["upload"], app: "A", accessKey: "k", dry: true });
  });
});
