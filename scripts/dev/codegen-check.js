#!/usr/bin/env node
/*
 * Runs React Native codegen on src/specs and writes the generated Java / ObjC++ / C++ sources to
 * build/codegen. Used to check that the specs are valid and that the native method signatures
 * match what codegen expects (the same generator runs inside apps built with the New Architecture).
 *
 *   node scripts/dev/codegen-check.js
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "../..");
const pkg = require(path.join(root, "package.json"));
const combine = require("@react-native/codegen/lib/cli/combine/combine-js-to-schema");
const RNCodegen = require("@react-native/codegen/lib/generators/RNCodegen");

const specsDir = path.join(root, pkg.codegenConfig.jsSrcsDir);
const files = fs
  .readdirSync(specsDir)
  .filter((f) => /^Native.*\.ts$/.test(f))
  .map((f) => path.join(specsDir, f));

const schema = combine.combineSchemasInFileList(files, "android", /NativeSampleTurboModule/);
const outputDirectory = path.join(root, "build/codegen");
fs.rmSync(outputDirectory, { recursive: true, force: true });
fs.mkdirSync(outputDirectory, { recursive: true });
fs.writeFileSync(path.join(outputDirectory, "schema.json"), JSON.stringify(schema, null, 2));

const ok = RNCodegen.generate(
  {
    libraryName: pkg.codegenConfig.name,
    schema,
    outputDirectory,
    packageName: pkg.codegenConfig.android.javaPackageName,
    assumeNonnull: false,
  },
  { generators: ["modulesAndroid", "modulesCxx", "modulesIOS"] },
);
if (!ok) {
  console.error("codegen failed");
  process.exit(1);
}
console.log("codegen OK ->", path.relative(root, outputDirectory));
for (const f of require("child_process").execSync(`find ${outputDirectory} -type f`).toString().trim().split("\n")) {
  console.log("  " + path.relative(root, f));
}
