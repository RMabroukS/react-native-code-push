#!/usr/bin/env node
/*
 * Builds a CodePush update for the example app and releases it to your code-push-server
 * (CodePush Console API), like `code-push release-react`:
 *
 *   1. react-native bundle  -> build/codepush/<platform>/CodePush/<index.android.bundle | main.jsbundle> + assets
 *   2. Hermes (when enabled) -> hermesc -emit-binary -O; the bytecode replaces the bundle (same file name)
 *   3. zip the CodePush/ folder (standard CodePush layout)
 *   4. POST /apps/<app>/deployments/<deployment>/release  (multipart: package + packageInfo)
 *   5. with --sourcemap: compose the Metro and Hermes source maps and upload the result for the new
 *      label (PUT .../releases/<label>/sourcemap) so crash reports are symbolicated
 *
 * Usage:
 *   node scripts/release-codepush.mjs --platform android [--deployment Staging] [--app NAME]
 *        [--description "text"] [--mandatory] [--target-binary-version 1.0] [--rollout 50]
 *        [--no-hermes] [--sourcemap] [--dry-run]
 *
 * Env (or example/codepush.env): CODEPUSH_SERVER_URL, CODEPUSH_ACCESS_KEY,
 * CODEPUSH_ANDROID_APP / CODEPUSH_IOS_APP.
 * The CodePush Console can also build and publish from the project folder (Publish update);
 * this script is the command-line equivalent for the example.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';
import { createRequire } from 'node:module';
import { exampleDir, loadEnv } from './env.mjs';

const require = createRequire(import.meta.url);
const sourcemapCli = require('../../scripts/codepush-sourcemap.js');

const env = loadEnv();

function parseArgs(argv) {
  const args = { deployment: 'Staging', hermes: true, mandatory: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--platform') args.platform = next();
    else if (a === '--deployment' || a === '-d') args.deployment = next();
    else if (a === '--app') args.app = next();
    else if (a === '--description') args.description = next();
    else if (a === '--mandatory') args.mandatory = true;
    else if (a === '--target-binary-version' || a === '-t') args.targetBinaryVersion = next();
    else if (a === '--rollout') args.rollout = Number(next());
    else if (a === '--no-hermes') args.hermes = false;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--sourcemap') args.sourcemap = true;
    else if (a === '--entry-file') args.entryFile = next();
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (args.platform !== 'android' && args.platform !== 'ios') throw new Error('--platform android|ios is required');
  return args;
}

function run(cmd, cmdArgs, opts = {}) {
  console.log(`$ ${[cmd, ...cmdArgs].join(' ')}`);
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', cwd: exampleDir, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} failed (exit ${r.status})`);
}

/** The binary version the update targets (versionName / MARKETING_VERSION), like the CLI. */
function readAppVersion(platform) {
  if (platform === 'android') {
    const gradle = fs.readFileSync(path.join(exampleDir, 'android/app/build.gradle'), 'utf8');
    const m = gradle.match(/versionName\s*[=]?\s*["']([^"']+)["']/);
    if (!m) throw new Error('versionName not found in android/app/build.gradle; pass --target-binary-version');
    return m[1];
  }
  const plist = fs.readFileSync(path.join(exampleDir, 'ios/CodePushExample/Info.plist'), 'utf8');
  const v = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  if (v && !v.includes('$(')) return v;
  const pbx = fs.readFileSync(path.join(exampleDir, 'ios/CodePushExample.xcodeproj/project.pbxproj'), 'utf8');
  const m = pbx.match(/MARKETING_VERSION = ([^;]+);/);
  if (!m) throw new Error('MARKETING_VERSION not found; pass --target-binary-version');
  return m[1].trim().replace(/"/g, '');
}

function hermesEnabled(platform) {
  if (platform === 'android') {
    const props = fs.readFileSync(path.join(exampleDir, 'android/gradle.properties'), 'utf8');
    const m = props.match(/^\s*hermesEnabled\s*=\s*(\w+)/m);
    return m ? m[1] === 'true' : true;
  }
  const podfile = fs.readFileSync(path.join(exampleDir, 'ios/Podfile'), 'utf8');
  const m = podfile.match(/:hermes_enabled\s*=>\s*(true|false)/);
  return m ? m[1] === 'true' : true; // Hermes is the default since RN 0.70
}

/** Same lookup order as the CodePush Console build worker (docs/publish-update.md). */
function findHermesc() {
  const osDir = process.platform === 'darwin' ? 'osx-bin' : process.platform === 'win32' ? 'win64-bin' : 'linux64-bin';
  const exe = process.platform === 'win32' ? 'hermesc.exe' : 'hermesc';
  const candidates = [
    'node_modules/react-native/node_modules/hermes-compiler/hermesc',
    'node_modules/hermes-compiler/hermesc',
    'node_modules/react-native/sdks/hermesc',
    'node_modules/hermes-engine',
  ].map(dir => path.join(exampleDir, dir, osDir, exe));
  return candidates.find(p => fs.existsSync(p));
}

function zipFolder(folder, zipPath) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name !== '.DS_Store') zip.addFile(full, path.relative(path.dirname(folder), full).split(path.sep).join('/'));
      }
    };
    walk(folder);
    zip.end();
    zip.outputStream.pipe(fs.createWriteStream(zipPath)).on('close', resolve).on('error', reject);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const platform = args.platform;
  const bundleName = platform === 'android' ? 'index.android.bundle' : 'main.jsbundle';
  const appVersion = args.targetBinaryVersion || readAppVersion(platform);
  const useHermes = args.hermes && hermesEnabled(platform);

  const outDir = path.join(exampleDir, 'build/codepush', platform);
  const codePushDir = path.join(outDir, 'CodePush');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(codePushDir, { recursive: true });

  // 1. Bundle JS + assets into CodePush/
  const entryFile = args.entryFile || 'index.js';
  run(process.execPath, [
    'node_modules/react-native/cli.js',
    'bundle',
    '--platform', platform,
    '--dev', 'false',
    '--entry-file', entryFile,
    '--bundle-output', path.join(codePushDir, bundleName),
    '--assets-dest', codePushDir,
    ...(useHermes ? ['--minify', 'false'] : []),
    // Source maps stay outside CodePush/ (they are not part of the update).
    ...(args.sourcemap ? ['--sourcemap-output', path.join(outDir, `${bundleName}.packager.map`)] : []),
  ]);
  let sourceMapPath = args.sourcemap ? path.join(outDir, `${bundleName}.packager.map`) : null;

  // 2. Hermes bytecode (same file name: the app loads it like a JS bundle)
  if (useHermes) {
    const hermesc = findHermesc();
    if (!hermesc) {
      throw new Error('Hermes is enabled but hermesc was not found (install dependencies first, or pass --no-hermes).');
    }
    const bundlePath = path.join(codePushDir, bundleName);
    run(hermesc, ['-emit-binary', '-O', '-w', ...(args.sourcemap ? ['-output-source-map'] : []), '-out', `${bundlePath}.hbc`, bundlePath]);
    fs.renameSync(`${bundlePath}.hbc`, bundlePath);
    if (args.sourcemap) {
      // hermesc writes <out>.map; compose it with the Metro map (columns become bytecode offsets).
      const hermesMap = path.join(outDir, `${bundleName}.hbc.map`);
      fs.renameSync(`${bundlePath}.hbc.map`, hermesMap);
      sourceMapPath = sourcemapCli.compose({
        packager: sourceMapPath,
        hermes: hermesMap,
        out: path.join(outDir, `${bundleName}.map`),
        cwd: exampleDir,
      });
    }
  }

  // 3. Zip (CodePush/... layout)
  const zipPath = path.join(outDir, `${platform}-codepush.zip`);
  await zipFolder(codePushDir, zipPath);
  const size = fs.statSync(zipPath).size;
  console.log(`Package: ${path.relative(exampleDir, zipPath)} (${size} bytes, Hermes: ${useHermes}, target binary: ${appVersion})`);

  if (args.dryRun) return;

  // 4. Release
  const serverUrl = (env.CODEPUSH_SERVER_URL || '').replace(/\/$/, '');
  const accessKey = env.CODEPUSH_ACCESS_KEY;
  const app =
    args.app || (platform === 'android' ? env.CODEPUSH_ANDROID_APP || 'CodePushExample-android' : env.CODEPUSH_IOS_APP || 'CodePushExample-ios');
  if (!serverUrl || !accessKey || !app) {
    throw new Error('CODEPUSH_SERVER_URL, CODEPUSH_ACCESS_KEY and the app name (--app or CODEPUSH_<PLATFORM>_APP) are required.');
  }
  const packageInfo = {
    appVersion,
    description: args.description || '',
    isMandatory: args.mandatory,
    ...(args.rollout ? { rollout: args.rollout } : {}),
  };
  const form = new FormData();
  form.append('package', new Blob([fs.readFileSync(zipPath)], { type: 'application/zip' }), path.basename(zipPath));
  form.append('packageInfo', JSON.stringify(packageInfo));
  const url = `${serverUrl}/apps/${encodeURIComponent(app)}/deployments/${encodeURIComponent(args.deployment)}/release`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessKey}`, Accept: 'application/vnd.code-push.v2+json' },
    body: form,
  });
  const text = await res.text();
  if (res.status !== 201) {
    throw new Error(`Release failed: ${res.status} ${text}`);
  }
  const released = JSON.parse(text).package;
  console.log(`Released ${released.label} to ${app}/${args.deployment} (appVersion ${released.appVersion}, hash ${released.packageHash})`);

  // 5. Source map for crash symbolication
  if (sourceMapPath) {
    const uploaded = await sourcemapCli.upload({
      server: serverUrl,
      accessKey,
      app,
      deployment: args.deployment,
      label: released.label,
      sourcemap: sourceMapPath,
    });
    console.log(`Uploaded the source map of ${released.label}${uploaded ? ` (${uploaded.sources} sources)` : ''}`);
  }
}

main().catch(e => {
  console.error(e.message || e);
  process.exit(1);
});
