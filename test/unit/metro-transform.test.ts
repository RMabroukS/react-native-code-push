/**
 * Metro consumes `src/` directly (package.json "react-native" field), transpiled by the React
 * Native Babel preset. Make sure every source file goes through that preset, and that the
 * codegen specs are accepted by @react-native/codegen (the same parser apps run at build time).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const srcFiles = (fs.readdirSync(path.join(root, "src"), { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => path.join(root, "src", f));

describe("Metro / Babel", () => {
  it.each(srcFiles.map((f) => [path.relative(root, f)]))("%s compiles with @react-native/babel-preset", (file) => {
    const babel = require("@babel/core");
    const result = babel.transformFileSync(path.join(root, file), {
      presets: [["module:@react-native/babel-preset", {}]],
      babelrc: false,
      configFile: false,
      cwd: root,
    });
    expect(result.code).toBeTruthy();
  });
});

describe("codegen specs", () => {
  it("parse into a schema with the expected modules and methods", () => {
    const combine = require("@react-native/codegen/lib/cli/combine/combine-js-to-schema");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const specsDir = path.join(root, pkg.codegenConfig.jsSrcsDir);
    const files = fs.readdirSync(specsDir).map((f: string) => path.join(specsDir, f));
    const schema = combine.combineSchemasInFileList(files, "android", /NativeSampleTurboModule/);
    const modules = schema.modules as Record<string, { moduleName: string; spec: { methods: { name: string }[] } }>;
    expect(Object.keys(modules).sort()).toEqual(["NativeCodePush", "NativeCodePushDialog"]);
    const methods = modules.NativeCodePush.spec.methods.map((m) => m.name).sort();
    expect(methods).toEqual(
      [
        "addListener",
        "allow",
        "clearPendingRestart",
        "clearUpdates",
        "disallow",
        "downloadAndReplaceCurrentBundle",
        "downloadUpdate",
        "getConfiguration",
        "getLatestRollbackInfo",
        "getNewStatusReport",
        "getUpdateMetadata",
        "installUpdate",
        "isFailedUpdate",
        "isFirstRun",
        "notifyApplicationReady",
        "recordStatusReported",
        "removeListeners",
        "restartApp",
        "saveStatusReportForRetry",
        "setLatestRollbackInfo",
        "getTelemetryValue",
        "setTelemetryValue",
      ].sort(),
    );
  });

  it("the legacy-architecture Java stand-ins match the generated spec classes", () => {
    const RNCodegen = require("@react-native/codegen/lib/generators/RNCodegen");
    const combine = require("@react-native/codegen/lib/cli/combine/combine-js-to-schema");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const specsDir = path.join(root, pkg.codegenConfig.jsSrcsDir);
    const schema = combine.combineSchemasInFileList(
      fs.readdirSync(specsDir).map((f: string) => path.join(specsDir, f)),
      "android",
      /NativeSampleTurboModule/,
    );
    const out = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "rncp-codegen-"));
    RNCodegen.generate(
      { libraryName: pkg.codegenConfig.name, schema, outputDirectory: out, packageName: pkg.codegenConfig.android.javaPackageName, assumeNonnull: false },
      { generators: ["modulesAndroid"] },
    );
    const abstractMethods = (src: string) => (src.match(/public abstract void [^;]+;/g) ?? []).sort();
    for (const name of ["NativeCodePushSpec", "NativeCodePushDialogSpec"]) {
      const generated = fs.readFileSync(path.join(out, "java/com/microsoft/codepush/react", `${name}.java`), "utf8");
      const oldArch = fs.readFileSync(path.join(root, "android/src/oldarch/java/com/microsoft/codepush/react", `${name}.java`), "utf8");
      expect(abstractMethods(oldArch)).toEqual(abstractMethods(generated));
    }
  });
});
