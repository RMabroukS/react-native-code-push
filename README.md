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

> Package name: `@rmabrouks/react-native-code-push` (placeholder, may change). The iOS pod is still
> called `CodePush` and the Android package is still `com.microsoft.codepush.react`, so native
> imports from the Microsoft version keep working.

Contents: [Requirements](#requirements) · [Install](#install) · [iOS setup](#ios-setup) ·
[Android setup](#android-setup) · [Server URL and deployment keys](#server-url-and-deployment-keys) ·
[Usage](#usage) · [Releasing updates](#releasing-updates) · [Hermes](#hermes) ·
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
`sync(options?, onStatus?, onProgress?, onBinaryVersionMismatch?)`, `getUpdateMetadata(updateState?)`,
`getCurrentPackage()`, `notifyAppReady()`, `restartApp(onlyIfUpdateIsPending?)`, `allowRestart()`,
`disallowRestart()`, `clearUpdates()`, `getConfiguration()`, and the enums `InstallMode`, `SyncStatus`,
`CheckFrequency`, `UpdateState`, `DeploymentStatus`, `DEFAULT_UPDATE_DIALOG`,
`DEFAULT_ROLLBACK_RETRY_OPTIONS`. Types are in `src/types.ts`. Native APIs (`CodePush.bundleURL`,
`setDeploymentKey`, `setServerURL`, `overrideAppVersion`, `CodePush.getJSBundleFile`,
`CodePushBuilder`, …) are as in the Microsoft version.

## Development

```sh
npm install
npm run lint && npm run typecheck
npm test                      # unit tests (acquisition client against a fake server, sync flows, codegen, Metro/Babel)
CODEPUSH_SERVER_DIR=/path/to/codepush-console/apps/server npm run test:integration
npm run codegen:check         # runs React Native codegen on src/specs into build/codegen
ANDROID_JAR=$ANDROID_HOME/platforms/android-35/android.jar scripts/dev/java-compile-check.sh
```

The integration test starts the server from `CODEPUSH_SERVER_DIR` (built with
`pnpm --filter @cpc/server build`) with JSON storage on port 3971 (`PORT`), releases Hermes-style
packages through the management API and runs update check → download → report status, a diff update,
and `sync()` end to end. With `redis-server` on the PATH it also checks the server's metrics.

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

## License

MIT. Original work © Microsoft Corporation; see [LICENSE.md](LICENSE.md).
