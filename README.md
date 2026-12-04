# @rmabrouks/react-native-code-push

Over-the-air (OTA) JavaScript updates for React Native apps, served by **your own
[code-push-server](https://github.com/microsoft/code-push-server)** (for example the CodePush
Console server).

This is a maintained fork of [`microsoft/react-native-code-push`](https://github.com/microsoft/react-native-code-push)
(archived at 9.0.1). It keeps the same JavaScript API, so an app only changes the import, and adds:

- React Native **0.76 → 0.88+** and React 19.
- **New Architecture**: a codegen spec (`NativeCodePush`), TurboModules on iOS and Android, bridgeless
  restarts (Android `ReactHost`, iOS `RCTHost`/`RCTReactNativeFactory`). The legacy bridge still works.
- **No App Center**: no default server; the server URL comes from your native config.
- A built-in, dependency-free acquisition client (no `code-push` npm package), written in TypeScript;
  types ship with the package.
- **Hermes** updates (Hermes bytecode in the standard `CodePush/` zip layout).
- **Segments**: custom device attributes (`codePush.setAttributes`) and device context sent with
  update checks, so the server can target a release at a subset of devices.
- **Crash and session reporting** to your own CodePush server (crash-free sessions, error groups
  per release, symbolicated with uploaded source maps). On by default, opt-out in JS or natively.

> Package name: `@rmabrouks/react-native-code-push` (placeholder, may change). The iOS pod is still
> called `CodePush` and the Android package is still `com.microsoft.codepush.react`, so native
> imports from the Microsoft version keep working.

Contents: [Requirements](#requirements) · [Install](#install) · [iOS setup](#ios-setup) ·
[Android setup](#android-setup) · [Server URL and deployment keys](#server-url-and-deployment-keys) ·
[Usage](#usage) · [Releasing updates](#releasing-updates) · [Hermes](#hermes) ·
[Segments](#segments) · [Crash reporting](#crash-reporting) · [Privacy: what is sent](#privacy-what-is-sent) ·
[Migrating from microsoft/react-native-code-push](#migrating-from-microsoftreact-native-code-push) ·
[API](#api) · [Development](#development) · [Status and limitations](#status-and-limitations)

## Requirements

| | Supported |
| --- | --- |
| React Native | 0.76 or newer (tested against the 0.76 and 0.88 sources; example app on 0.88.1) |
| React | 18.2+ / 19 |
| Architecture | New Architecture (bridgeless, default since 0.76, the only one since 0.82) and the legacy bridge |
| JS engine | Hermes (default) or JSC |
| iOS | 15.1+, CocoaPods, Swift or Objective-C app delegate |
| Android | minSdk 24, AGP 8 / 9, Java 17 |
| Server | code-push-server protocol (`/v0.1/public/codepush/update_check`, `report_status/deploy`, `report_status/download`) |

Windows (react-native-windows) support from the Microsoft version was removed.

## Install

```sh
npm install @rmabrouks/react-native-code-push
cd ios && pod install
```

Autolinking registers the native module on both platforms. You still need the native setup below:
the app must start from the bundle that CodePush chooses (the latest update, or the one inside the
binary).

## iOS setup

### 1. Start React Native from `CodePush.bundleURL()`

React Native 0.79+ (Swift, `RCTReactNativeFactory`; in 0.88 this is in `SceneDelegate.swift`, in
0.79–0.87 in the `ReactNativeDelegate` class of `AppDelegate.swift`):

```swift
import CodePush   // add

// ...
override func bundleURL() -> URL? {
#if DEBUG
  RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
  CodePush.bundleURL()   // was: Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
}
```

React Native 0.76–0.78 with an Objective-C `AppDelegate.mm`:

```objc
#import <CodePush/CodePush.h>

- (NSURL *)bundleURL
{
#if DEBUG
  return [[RCTBundleURLProvider sharedSettings] jsBundleURLForBundleRoot:@"index"];
#else
  return [CodePush bundleURL];
#endif
}
```

If `import CodePush` does not resolve in Swift, add `#import <CodePush/CodePush.h>` to the app's
bridging header instead.

`restartApp()` / `InstallMode.IMMEDIATE` reload React Native through `RCTReloadCommand`. In bridgeless
mode `RCTHost` asks `bundleURL()` again on every reload, so the method above is all that is needed.

### 2. Info.plist

```xml
<key>CodePushServerURL</key>
<string>https://codepush.example.com</string>
<key>CodePushDeploymentKey</key>
<string>YOUR_IOS_DEPLOYMENT_KEY</string>
<!-- Optional (see "Crash reporting"): -->
<key>CodePushCrashReporting</key>
<true/>
<key>CodePushCrashSampleRate</key>
<real>1.0</real>
```

## Android setup

### 1. Start React Native from `CodePush.getJSBundleFile()`

React Native 0.82+ (template without `ReactNativeHost`), `MainApplication.kt`:

```kotlin
import com.microsoft.codepush.react.CodePush

override val reactHost: ReactHost by lazy {
  getDefaultReactHost(
    context = applicationContext,
    packageList = PackageList(this).packages,
    jsBundleFilePath = CodePush.getJSBundleFile(applicationContext),
  )
}
```

React Native 0.76–0.81 (template with `DefaultReactNativeHost`; works for both architectures because
`getDefaultReactHost(context, reactNativeHost)` passes `jsBundleFile` on to the `ReactHost`):

```kotlin
override val reactNativeHost: ReactNativeHost =
  object : DefaultReactNativeHost(this) {
    override fun getPackages(): List<ReactPackage> = PackageList(this).packages
    override fun getJSMainModuleName(): String = "index"
    override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG
    override fun getJSBundleFile(): String = CodePush.getJSBundleFile(applicationContext)   // add
    override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
    override val isHermesEnabled: Boolean = BuildConfig.IS_HERMES_ENABLED
  }
```

`CodePush.getJSBundleFile(context)` creates the CodePush package from resources if autolinking has not
created it yet, so argument order does not matter. The old `CodePush.getJSBundleFile()` (no
argument) still works when it is called after `PackageList(this).packages`.

Restarts in bridgeless mode reload the `ReactHost` after pointing it at the new bundle. Because
`ReactHost.setBundleSource()` is a no-op in release builds, the library swaps the
`JSBundleLoader` held by the `DefaultReactHostDelegate` (found by type via reflection; consumer
ProGuard/R8 rules are included). If that ever fails on a future React Native version, the update is
not lost: it is applied on the next cold start, and a log line says so.

### 2. strings.xml

`android/app/src/main/res/values/strings.xml`:

```xml
<string moduleConfig="true" name="CodePushServerUrl">https://codepush.example.com</string>
<string moduleConfig="true" name="CodePushDeploymentKey">YOUR_ANDROID_DEPLOYMENT_KEY</string>
<!-- Optional (see "Crash reporting"): -->
<string moduleConfig="true" name="CodePushCrashReporting">true</string>
<string moduleConfig="true" name="CodePushCrashSampleRate">1.0</string>
```

`CodePushDeploymentKey` is required by the autolinked package
(`new CodePush(getResources().getString(R.string.CodePushDeploymentKey), ...)`).

Use `https://` in production. For a plain `http://` server during development, Android needs
`android:usesCleartextTraffic="true"` (or a network security config) in release builds.

### 3. Optional: `codepush.gradle`

```groovy
// android/app/build.gradle, after `apply plugin: "com.facebook.react"`
apply from: "../../node_modules/@rmabrouks/react-native-code-push/android/codepush.gradle"
```

It writes a `CodePushHash` asset (hash of the JS bundle + assets in the APK), which lets CodePush skip
an update that is identical to what the APK already contains. It is optional: the binary itself is
identified by `PackageInfo.lastUpdateTime` (updates downloaded for an older APK are discarded after a
store update), so the Microsoft `CODE_PUSH_APK_BUILD_TIME` resource is no longer required.

## Server URL and deployment keys

There is **no default server**. Set the server URL per platform:

| Platform | Setting | Runtime override |
| --- | --- | --- |
| iOS | `CodePushServerURL` in Info.plist | `[CodePush setServerURL:@"…"]` before React Native starts |
| Android | `CodePushServerUrl` string resource | `new CodePushBuilder(key, context).setServerUrl("…").build()` (only if you register the package yourself instead of autolinking) |

The URL is the base URL of the server's API (the same URL the CLI logs in to), for example
`https://codepush.example.com` or, locally, `http://10.0.2.2:3001` from the Android emulator and
`http://localhost:3001` from the iOS simulator. The client calls
`<serverUrl>/v0.1/public/codepush/update_check`, `.../report_status/deploy` and
`.../report_status/download`. If no URL is configured, `sync()`/`checkForUpdate()` fail with
"CodePush server URL is not configured".

Deployment keys come from the server (CodePush Console → app → Deployments, or
`code-push-standalone deployment ls <app> -k`). iOS and Android are separate apps on the server, so
they have different keys. A key can be overridden at runtime with `sync({ deploymentKey })` or
`checkForUpdate(deploymentKey)` (for example to move testers to a "Beta" deployment).

## Usage

The API is the same as Microsoft's
([reference](https://github.com/microsoft/react-native-code-push/blob/master/docs/api-js.md)).

```tsx
import codePush from "@rmabrouks/react-native-code-push";

function App() { /* ... */ }

// Check on every start, install in the background, apply on the next restart:
export default codePush(App);

// Or choose the behaviour:
export default codePush({
  checkFrequency: codePush.CheckFrequency.ON_APP_RESUME,
  installMode: codePush.InstallMode.ON_NEXT_RESUME,
  minimumBackgroundDuration: 60,
  mandatoryInstallMode: codePush.InstallMode.IMMEDIATE,
})(App);
```

Manual control:

```ts
import codePush, { SyncStatus } from "@rmabrouks/react-native-code-push";

await codePush.notifyAppReady();          // required if you don't use codePush()/sync()
const status = await codePush.sync(
  { installMode: codePush.InstallMode.IMMEDIATE, updateDialog: true },
  (s) => console.log(SyncStatus[s]),
  ({ receivedBytes, totalBytes }) => console.log(receivedBytes, totalBytes),
);

const update = await codePush.checkForUpdate();
if (update) {
  const local = await update.download();
  await local.install(codePush.InstallMode.ON_NEXT_RESTART);
}
```

Important: an installed update must call `notifyAppReady()` (done by `codePush()` / `sync()`)
after it starts, otherwise it is rolled back on the next start.

## Releasing updates

An update is a zip with a `CodePush/` folder containing the bundle (`index.android.bundle` or
`main.jsbundle`) and its assets, released to an app + deployment with a target binary version:

- **CodePush Console**: *Publish update* (project folder, GitHub or the local agent) builds the
  bundles (including Hermes) and releases them.
- **CLI** (`code-push-standalone`, from code-push-server): `code-push-standalone release-react <app> android -d Staging`.
- **Script**: `example/scripts/release-codepush.mjs` shows the whole process in ~200 lines
  (bundle → hermesc → zip → `POST /apps/<app>/deployments/<deployment>/release`).

The target binary version must match the app's version (`versionName` / `CFBundleShortVersionString`)
or be a semver range that contains it.

## Hermes

Hermes updates need nothing special on the device:

- The update keeps the normal bundle file name (`CodePush/index.android.bundle`,
  `CodePush/main.jsbundle`); the file contents are Hermes bytecode (`hermesc -emit-binary`). React
  Native recognizes bytecode by its header and loads it from the file path CodePush returns.
- The native code finds the bundle anywhere inside the unzipped update (it searches for the expected
  file name), so the standard `CodePush/` folder works as-is, and assets next to the bundle are
  resolved relative to it.
- Compile with the same Hermes version as the app binary (the `hermesc` in the app's
  `node_modules`: `hermes-compiler/hermesc/<os>-bin` on RN 0.8x, `react-native/sdks/hermesc` before).
  Bytecode from a different Hermes version fails to load and the update is rolled back on the next
  start.
- Bundle with `--minify false` when compiling with Hermes (as React Native's own build does).

## Segments

A CodePush Console server (Phase 2 wave 3 or later) can target a release, or a whole deployment, at
**segments**: sets of devices defined by rules on device properties. With every update check the SDK
sends the device context and the custom attributes you set:

```ts
import codePush from "@rmabrouks/react-native-code-push";

codePush.setAttributes({ plan: "pro", city: "Cairo", beta: true, level: 3 });
codePush.setAttributes({ city: null });   // removes "city"
codePush.getAttributes();                 // { plan: "pro", beta: true, level: 3 }
codePush.clearAttributes();
```

- Attributes are stored on the device (a small file next to CodePush's other data, no
  AsyncStorage) and survive restarts; `setAttributes` merges and returns the resulting set.
  `setSegmentAttributes` is the same function under the name the server documentation uses.
- Limits (SDK protocol v1): at most 20 attributes; keys match `^[A-Za-z][A-Za-z0-9_.-]{0,39}$` and
  are not a built-in property (`appVersion`, `label`, `platform`, `osVersion`, `deviceModel`,
  `country`, `locale`, `sdkVersion`, `clientUniqueId`, `bucket`); values are strings of at most 200
  characters, finite numbers or booleans; the JSON text of all attributes is at most 2,048
  characters. Invalid entries are skipped with a log line, never thrown.
- Set attributes **before** the update check that should use them (for example before `codePush()`
  mounts, or call `sync()` again after a login). An attribute changes which release the server offers
  only at the next check.
- Do not put secrets or personal data in attributes: the server stores the last values per device to
  estimate segment sizes.

Servers that do not know segments ignore the extra query parameters (an older code-push-server
includes them in its update-check cache key, which only lowers its cache hit rate).

## Minimum supported version (force a store update)

On a CodePush Console server (polish round or later) an Owner or Admin can set, per deployment, the
**minimum supported binary version** (e.g. `2.4.0`), with an optional message and App Store / Google
Play URLs. Devices whose binary (`appVersion`) is older are told to update from the store. The server
sends this with every update check; this SDK (10.0.0-alpha.3+) reads it:

```ts
import codePush from "@rmabrouks/react-native-code-push";

// 1. Built-in prompt: sync() shows "Update required" and opens the store page instead of installing
//    an OTA update, then resolves SyncStatus.STORE_UPDATE_REQUIRED.
codePush.sync({ storeUpdatePrompt: true });

// Texts are configurable (English defaults in codePush.DEFAULT_STORE_UPDATE_PROMPT):
codePush.sync({
  storeUpdatePrompt: {
    title: "تحديث مطلوب",
    message: "هذا الإصدار لم يعد مدعومًا. حدّث التطبيق من المتجر.",
    updateButtonLabel: "تحديث",
    laterButtonLabel: "لاحقًا",
    allowLater: false, // true adds a "Later" button that just closes the prompt
  },
});

// Works with the HOC too: codePush({ checkFrequency: ..., storeUpdatePrompt: true })(App)

// 2. Your own UI: ask the server (one update check) ...
const requirement = await codePush.getUpdateRequirement(); // null when no minimum is set
if (requirement?.required) {
  // requirement.minAppVersion ("2.4.0"), requirement.storeUrl (for this platform, or null),
  // requirement.message (the admins' text, or null)
}

// ... or read the flag on an update that checkForUpdate() found:
const update = await codePush.checkForUpdate();
if (update?.storeUpdateRequired) {
  /* update.storeUpdate has the same fields */
}
```

- Message priority in the built-in prompt: your `message` option, else the message the admins set in
  the console, else the English default. The only button (unless `allowLater`) opens `storeUrl` with
  `Linking.openURL`; without a URL for this platform it just closes the prompt (and logs).
- `sync()` without `storeUpdatePrompt` behaves exactly as before (it still installs OTA updates the
  server offers to the old binary). With the option, a device below the minimum gets no OTA install
  from that sync.
- The prompt is shown on every `sync()` while the binary stays below the minimum (for example on each
  app start with the default `checkFrequency`), so a user who comes back from the store without
  updating sees it again.
- Wire format (`update_info`, only present when a minimum is set): `min_app_version`,
  `force_store_update` (this binary is below it: the server compares the `app_version` the check
  sent), `store_url` (picked for the `platform` the check sent), `store_update_message`. Older SDKs and
  the Microsoft SDK ignore these fields; servers without the feature never send them, and
  `getUpdateRequirement()` then resolves `null`.

## Crash reporting

The SDK reports to the configured CodePush server (`POST <serverUrl>/v0.1/public/codepush/report_events`):

- **Sessions**: one per JS start (a cold start, or a JS reload after a CodePush restart), with the
  running release label, for crash-free session rates per release.
- **JS errors**: the global error handler (`ErrorUtils`, chained: React Native's own handler still
  runs) records fatal and non-fatal errors with message, stack, release label, app version and the
  last 20 breadcrumbs. A fatal error is written to disk synchronously before the app terminates and is
  sent at the next launch. Unhandled promise rejections are recorded as non-fatal errors on Hermes in
  release builds (React Native owns the rejection tracker in development; JSC is not supported).
- **Native crashes**, detected at the next launch (there is no native crash library in the SDK):
  - an uncaught Java/Kotlin exception (Android) or `NSException` (iOS) leaves a marker with its type,
    message and native stack (sent as text, not symbolicated);
  - a session that ended while the app was in the foreground without any of the above, a JS fatal
    error or a CodePush restart is reported as `AbnormalExit` (a signal crash such as `SIGSEGV`, an
    out-of-memory or watchdog kill; rarely, the device powering off). Sessions that end in the
    background (the system or the user killing a backgrounded app) are not crashes. An update applied
    by a native restart is not counted either, unless that update was rolled back.
- **Breadcrumbs**: CodePush events (update checks, sync status, downloads, installs, restarts,
  rollbacks) and your own: `codePush.addBreadcrumb("Opened checkout")`,
  `codePush.addBreadcrumb("Home -> Cart", "navigation")`.

Reports are queued on disk (at most 50 sessions and 20 errors; when full, non-fatal errors are
dropped before fatal ones, oldest first) and sent a few seconds
after start and when the app goes to the background, in requests of at most 20 sessions / 10 errors /
60 KB. A failed send is retried at a later launch or background with exponential backoff; a `429` is
retried after its `Retry-After`; a `400`/`413` answer drops the items. At most 10 distinct non-fatal
errors are recorded per session. Nothing is ever thrown into the app by the reporter.

**Configuration.** Crash reporting is **on by default in release builds** (never in development
builds) and only talks to your `CodePushServerURL`/`CodePushServerUrl`:

```tsx
export default codePush({ crashReporting: false })(App);          // off
export default codePush({ sampleRate: 0.25 })(App);               // 25 % of devices report
codePush.startCrashReporting({ enabled: true, sampleRate: 1 });   // without the HOC / earlier
```

| Setting | iOS (Info.plist) | Android (strings.xml) | JS |
| --- | --- | --- | --- |
| On/off | `CodePushCrashReporting` (Boolean) | `CodePushCrashReporting` (`true`/`false`) | `crashReporting` option / `startCrashReporting({ enabled })` |
| Sample rate (0–1) | `CodePushCrashSampleRate` (Number) | `CodePushCrashSampleRate` | `sampleRate` option / `startCrashReporting({ sampleRate })` |

- Either side set to `false` turns reporting off, and queued reports are deleted. The native key
  also keeps the native exception handler from being installed.
- The sample is chosen per device (from its install id), so a sampled device sends all its sessions
  and errors and the crash-free rate stays unbiased. The device sends its rate (`sample_rate`) and
  the server scales session, crash and error counts by `1 / sampleRate`, so absolute numbers stay
  right too (device counts are the sampled devices). The JS `sampleRate` wins over the native key.
- Reporting starts when `codePush()` wraps your root component, or at the first `sync()` /
  `notifyAppReady()`. To catch errors thrown while your modules load, call
  `codePush.startCrashReporting()` at the top of `index.js`.
- Using another crash reporter (Sentry, Crashlytics) too is fine: the JS handler chains whichever
  handler was installed before it, and the native handlers chain the previous handler. Install the
  other SDK first if you want it to see errors before CodePush does.

### Source maps (symbolicated JS stacks)

Hermes stack traces contain bytecode offsets. Upload the **composed** source map of each release
(Metro map + Hermes map) so the server can symbolicate:

```sh
# 1. bundle with a source map, compile with hermesc -output-source-map, then compose:
npx codepush-sourcemap compose --packager index.android.bundle.packager.map \
  --hermes index.android.bundle.hbc.map --out index.android.bundle.map
# 2. upload it for the label you just released:
CODEPUSH_SERVER_URL=https://codepush.example.com CODEPUSH_ACCESS_KEY=... \
  npx codepush-sourcemap upload --app MyApp-Android --deployment Production --label v42 \
  --sourcemap index.android.bundle.map
```

`compose` runs the app's `react-native/scripts/compose-source-maps.js`; `upload` calls
`PUT /apps/<app>/deployments/<deployment>/releases/<label>/sourcemap`. The example's
`scripts/release-codepush.mjs --sourcemap` does all of it for a release. Upload the map of exactly
the bundle you released, before or right after releasing (errors are grouped by symbolicated frames
at ingest). Without Hermes, upload the Metro map as is.

## Privacy: what is sent

| Request | Fields | When |
| --- | --- | --- |
| Update check (existing) | deployment key, app version, installed label/hash, `client_unique_id` | each check |
| Update check (new, protocol v1) | `platform`, `os_version`, `device_model`, `country` and `locale` (from the device's language/region **settings**, not location), your `attrs` | each check |
| Reports (new) | `client_unique_id`, deployment key, app version, label, platform, OS version, device model, SDK version; sessions (random id, start time, label); errors (name, message, stack, label, app version, breadcrumbs, time) | a few seconds after start, on background |

- No identifiers beyond the existing `client_unique_id` (a random install id on Android; the
  `identifierForVendor` value on iOS, as before) are added. No IP-based location, no advertising id,
  no user id unless you put one in attributes, error messages or breadcrumbs (don't).
- Error messages and breadcrumbs are sent as they are: keep personal data (emails, names, tokens) out
  of thrown error messages and `addBreadcrumb`.
- Everything goes only to your own server; nothing is sent to Microsoft or any third party. The
  pod's privacy manifest (`ios/PrivacyInfo.xcprivacy`) declares crash data and performance data
  (sessions), not linked to the user, not used for tracking, for app functionality. Review your
  app's App Store privacy answers accordingly.

## Migrating from microsoft/react-native-code-push

1. `npm uninstall react-native-code-push && npm install @rmabrouks/react-native-code-push`, then
   `cd ios && pod install`.
2. Replace imports: `from "react-native-code-push"` → `from "@rmabrouks/react-native-code-push"`
   (Jest mocks too). The default export and its members are unchanged; enums and types are also
   available as named exports (`SyncStatus`, `InstallMode`, `RemotePackage`, …).
3. Set the server URL (`CodePushServerURL` / `CodePushServerUrl`): there is no App Center default.
4. Android `codepush.gradle`: change the path to
   `node_modules/@rmabrouks/react-native-code-push/android/codepush.gradle` or remove the line (it is
   optional now).
5. Update `MainApplication` / `AppDelegate` as shown above if you move to the New Architecture.
   Native class names (`CodePush`, `CodePushBuilder`, `com.microsoft.codepush.react`) are unchanged.

Behaviour changes:

- Removed: the `code-push` npm dependency, App Center defaults and the App Center "disable API calls"
  logic, Windows, `rnpm`/`react-native link` scripts, `createJSModules`.
- `CodePush.AcquisitionSdk` is now a promise-based client (`AcquisitionClient`); only relevant if you
  replaced it in tests via `setUpTestDependencies`.
- Update-check and report requests time out after 30 s (they could hang forever before).
- Android: `CODE_PUSH_APK_BUILD_TIME` is no longer needed (see above).
- iOS: download progress events are also sent from a timer (≈10/s), because frame observers are not
  driven in bridgeless mode.
- Storage locations and keys are unchanged. Switching libraries means shipping a new binary, and as
  with any binary update, OTA updates installed for the previous binary are discarded on its first
  start (the new binary runs its own bundle until the next update).

## API

`codePush(options?)(Component)` / `codePush(Component)`, `checkForUpdate(deploymentKey?, onBinaryVersionMismatch?)`,
`getUpdateRequirement(deploymentKey?)` (minimum supported version; `sync` option `storeUpdatePrompt`,
`SyncStatus.STORE_UPDATE_REQUIRED`, `DEFAULT_STORE_UPDATE_PROMPT`),
`sync(options?, onStatus?, onProgress?, onBinaryVersionMismatch?)`, `getUpdateMetadata(updateState?)`,
`getCurrentPackage()`, `notifyAppReady()`, `restartApp(onlyIfUpdateIsPending?)`, `allowRestart()`,
`disallowRestart()`, `clearUpdates()`, `getConfiguration()`, segments (`setAttributes(attrs)` /
`setSegmentAttributes`, `getAttributes()`, `clearAttributes()`), crash reporting
(`startCrashReporting({ enabled?, sampleRate? })`, `addBreadcrumb(message, category?)`, the
`crashReporting` / `sampleRate` options of `codePush()`), and the enums `InstallMode`, `SyncStatus`,
`CheckFrequency`, `UpdateState`, `DeploymentStatus`, `DEFAULT_UPDATE_DIALOG`,
`DEFAULT_ROLLBACK_RETRY_OPTIONS`. Types are in `src/types.ts`. Native APIs (`CodePush.bundleURL`,
`setDeploymentKey`, `setServerURL`, `overrideAppVersion`, `CodePush.getJSBundleFile`,
`CodePushBuilder`, …) are as in the Microsoft version.

## Development

```sh
npm install
npm run lint && npm run typecheck
npm test                      # unit tests (acquisition client against a fake server, sync flows, segments,
                              # crash reporting queue/backoff/handlers, source map CLI, codegen, Metro/Babel)
CODEPUSH_SERVER_DIR=/path/to/codepush-console/apps/server npm run test:integration
npm run codegen:check         # runs React Native codegen on src/specs into build/codegen
ANDROID_JAR=$ANDROID_HOME/platforms/android-35/android.jar scripts/dev/java-compile-check.sh
```

The integration test starts the server from `CODEPUSH_SERVER_DIR` (built with
`pnpm --filter @cpc/server build`) with JSON storage on port 3971 (`PORT`; the files run one after the other), releases Hermes-style
packages through the management API and runs update check → download → report status, a diff update,
and `sync()` end to end. With `redis-server` on the PATH it also checks the server's metrics.
`test/integration/crash-segments.integration.test.ts` checks SDK protocol v1: a contract mock of
`report_events` (always runs), then, against the real server, update checks with the new parameters,
segment targeting, crash ingestion and source map upload (each skipped with a message when the
server build does not have the feature).

Layout: `src/` (TypeScript, consumed directly by Metro; `lib/` is the compiled output for `main`/`types`),
`src/specs/` (codegen specs), `android/` (library module; `src/oldarch` holds the legacy-architecture
stand-ins for the codegen classes), `ios/CodePush/` (pod sources; `CodePushTurboModule.mm` is the New
Architecture glue), `example/` (React Native 0.88 app, see its README).

## Status and limitations

- The native code was **not compiled or run on a device** as part of this fork's first version:
  Android sources compile with `javac` against `android.jar` + React Native API stubs, but no Gradle
  build was possible in the environment it was written in; iOS was not built at all. The CI workflow
  includes Android (`assembleRelease`) and iOS (`xcodebuild`) builds of the example app — treat the
  first green run there, and a device test of `restartApp()` in bridgeless mode, as the real check.
- Code signing (`CodePushPublicKey`) is kept as in the Microsoft version but not exercised.
- 10.0.0-alpha.2 (segments, crash reporting): the JS side is unit-tested and the protocol was
  checked against the server; the native additions (telemetry file store, synchronous
  `getTelemetryValue`/`setTelemetryValue`, exception markers, device fields in `getConfiguration`)
  were not compiled or run on a device. See CHANGELOG.
- 10.0.0-alpha.3 (minimum supported version) is JavaScript only (no native change); the prompt uses
  the same `Alert` adapter as the update dialog and React Native's `Linking`.

## License

MIT. Original work © Microsoft Corporation; see [LICENSE.md](LICENSE.md).
