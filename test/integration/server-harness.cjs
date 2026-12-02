#!/usr/bin/env node
/*
 * Starts the CodePush Console server (fork of microsoft/code-push-server) in-process with JSON
 * (in-memory) storage, creates an account + access key, and listens on PORT (default 3971).
 * Prints one line `READY {"url":..., "accessKey":...}` to stdout when it is ready.
 *
 *   SERVER_DIR=/path/to/codepush-console/apps/server PORT=3971 node test/integration/server-harness.cjs
 *
 * SERVER_DIR must contain a build (bin/script/default-server.js): `pnpm --filter @cpc/server build`.
 * Optional: REDIS_HOST/REDIS_PORT to enable metrics (report_status counters).
 */
const path = require("path");
const crypto = require("crypto");

const serverDir = process.env.SERVER_DIR;
if (!serverDir) {
  console.error("SERVER_DIR is not set");
  process.exit(2);
}
const port = Number(process.env.PORT || 3971);

process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.EMULATED = "false";
delete process.env.DEBUG_DISABLE_AUTH;
process.env.STORAGE_BACKEND = "json";
process.env.SERVER_URL = process.env.SERVER_URL || `http://127.0.0.1:${port}`;

const defaultServer = require(path.join(serverDir, "bin/script/default-server.js"));

defaultServer.start(async (err, app, storage) => {
  if (err) {
    console.error("Server failed to start:", err);
    process.exit(1);
  }
  try {
    const now = Date.now();
    const accountId = await storage.addAccount({
      createdTime: now,
      name: "rncp integration",
      email: `rncp-${crypto.randomBytes(4).toString("hex")}@example.com`,
    });
    const accessKeyName = crypto.randomBytes(24).toString("hex");
    await storage.addAccessKey(accountId, {
      name: accessKeyName,
      createdTime: now,
      createdBy: "rncp-integration",
      friendlyName: "rncp-integration",
      description: "rncp-integration",
      expires: now + 24 * 3600 * 1000,
    });
    const server = app.listen(port, "127.0.0.1", () => {
      process.stdout.write(`READY ${JSON.stringify({ url: `http://127.0.0.1:${port}`, accessKey: accessKeyName })}\n`);
    });
    server.on("error", (e) => {
      console.error("listen failed:", e.message);
      process.exit(1);
    });
  } catch (e) {
    console.error("Seeding failed:", e);
    process.exit(1);
  }
}, /* useJsonStorage */ true);
