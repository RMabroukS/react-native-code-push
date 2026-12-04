# Changelog

## 10.0.0-alpha.3 (unreleased)

Device side of the CodePush Console "Minimum supported version" (force a store update). JavaScript
only, additive: servers without the feature never send the fields and nothing changes.

### Added
- The update check reads the optional `update_info` fields `min_app_version`, `force_store_update`,
  `store_url` and `store_update_message` (`parseStoreUpdate`, `AcquisitionClient.queryUpdate()`;
  `queryUpdateWithCurrentPackage()` is unchanged).
- `codePush.getUpdateRequirement(deploymentKey?)` resolves `{ minAppVersion, required, storeUrl,
  message }` or `null`; `RemotePackage.storeUpdateRequired` / `storeUpdate` on what
  `checkForUpdate()` returns.
- `sync({ storeUpdatePrompt: true | { title, message, updateButtonLabel, laterButtonLabel,
  allowLater } })`: below the minimum, a prompt opens the store page (`Linking.openURL`) instead of an
  OTA install; resolves the new `SyncStatus.STORE_UPDATE_REQUIRED` (9). English defaults in
  `DEFAULT_STORE_UPDATE_PROMPT`; the admins' server message is used unless the app sets `message`.
- TypeScript: `StoreUpdateRequirement`, `StoreUpdatePrompt`, `UpdateCheckDetails`.

### Compatibility
- Replacement acquisition clients (`setUpTestDependencies`) without `queryUpdate` keep working; the
  requirement is then `null`.

## 10.0.0-alpha.2 (unreleased)

Device side of CodePush Console Phase 2 wave 3 ("SDK protocol v1": segments and crash reporting).
Everything is additive: servers without wave 3 keep working (they ignore the new update-check
parameters; `report_events` failures only keep reports queued).

### Added
- Segments: `setAttributes(attrs)` (alias `setSegmentAttributes`), `getAttributes()`,
  `clearAttributes()`. Attributes are persisted on the device and sent with every update check as
  `attrs` (JSON), together with `segment_protocol=1`, `platform`, `os_version`, `device_model`,
  `country` and `locale` (locale settings, not geolocation).
- Crash and session reporting to `POST /v0.1/public/codepush/report_events`: sessions per JS start,
  JS errors (global `ErrorUtils` handler chaining the previous one; Hermes unhandled rejections in
  release builds), native crash markers (Android uncaught exception handler, iOS
  `NSUncaughtExceptionHandler`, both chaining) and `AbnormalExit` for a session that ended in the
  foreground without a clean exit; breadcrumbs (`addBreadcrumb`, plus CodePush events). Disk queue
  (50 sessions / 20 errors, non-fatal errors evicted first), batches (20 / 10 / 60 KB, one deployment key each), exponential backoff,
  `Retry-After` on 429, drop on 400/413, 10 non-fatal errors per session.
- Configuration: `codePush({ crashReporting, sampleRate })`, `startCrashReporting({ enabled,
  sampleRate })`; native keys `CodePushCrashReporting` and `CodePushCrashSampleRate` (Info.plist /
  strings.xml). On by default in release builds, off in development builds; per-device sampling
  (a rate below 1 is sent as `sample_rate`, so the server scales counts).
- Native module: synchronous `getTelemetryValue(key)` / `setTelemetryValue(key, value)` (codegen
  spec, Android old-arch stand-in, iOS `RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD`) backed by
  `CodePushTelemetry/<key>.json` files; read-only key `runningPackage` (label, hash, deployment key
  of the running package, so a crash during JS startup is attributed to the right release).
  `getConfiguration()` adds `platform`, `osVersion`, `deviceModel`, `locale`, `country`,
  `crashReporting`, `crashSampleRate`.
- `codepush-sourcemap` CLI (`compose` the Metro + Hermes maps, `upload` to
  `PUT /apps/:app/deployments/:dep/releases/:label/sourcemap`); `--sourcemap` in the example's
  release script.
- iOS privacy manifest declares crash data and performance data (not linked, no tracking).
- TypeScript: `CrashReportingOptions`, `SegmentAttributes`, `SegmentAttributeValue`,
  `DeviceContext`, `ReportEventsResult`; `CodePushOptions.crashReporting` / `sampleRate`.

### Not verified
- The native additions were not compiled or run (no Xcode / Android SDK in the environment):
  telemetry file store, synchronous methods under both architectures, exception handlers, device
  fields, `runningPackage`. The JS side is covered by unit tests with an in-memory native module.

## 10.0.0-alpha.1 (unreleased)

First version of the fork of `microsoft/react-native-code-push` 9.0.1 (archived), published as
`@rmabrouks/react-native-code-push`.

### Added
- New Architecture support: codegen specs (`src/specs/NativeCodePush.ts`, `NativeCodePushDialog.ts`,
  `codegenConfig` in package.json); Android modules extend the generated spec classes and are
  registered as TurboModules (`BaseReactPackage`); iOS `CodePushTurboModule.mm` makes `CodePush` a
  TurboModule. The legacy bridge keeps working (Android `src/oldarch` stand-ins, iOS interop).
- Android bridgeless restart: the `ReactHost` is pointed at the new bundle and reloaded.
- `CodePush.getJSBundleFile(Context)` (Android) for `getDefaultReactHost(jsBundleFilePath = …)`;
  `new CodePush(Context)` (deployment key from resources).
- `[CodePush setServerURL:]` (iOS).
- Built-in TypeScript acquisition client (`AcquisitionClient`) with request timeouts; typed errors
  (`CodePushHttpError` with `statusCode`).
- TypeScript sources and bundled type definitions; named exports for enums and types.
- Example app (React Native 0.88.1) with scripts to configure the server/keys and to release updates
  (bundle → Hermes → zip → release API).
- Tests: unit tests (vitest) and an integration test against the CodePush Console server; codegen and
  Metro/Babel checks; `scripts/dev/java-compile-check.sh`; GitHub Actions workflow.

### Changed
- No default server URL (App Center removed); configure `CodePushServerURL` / `CodePushServerUrl`.
- Android library moved from `android/app` to `android/` (standard autolinking layout); Gradle file
  updated for AGP 8/9 (`compileSdk`/`minSdk` 24, Java 17, `react-android` dependency,
  `buildConfig` + `IS_NEW_ARCHITECTURE_ENABLED`, React Native codegen plugin under the New
  Architecture).
- Android: the binary is identified by `PackageInfo.lastUpdateTime` unless a
  `CODE_PUSH_APK_BUILD_TIME` resource exists; `codepush.gradle` is optional, uses the
  `androidComponents` API and no longer depends on the npm package name.
- Android: `AsyncTask` replaced by an executor; `ChoreographerCompat` (removed from RN) replaced by
  `android.view.Choreographer.FrameCallback`; `getCurrentActivity()` via the React context; the
  process-wide state (`didUpdate`, bundle file name, "initialized after restart") no longer depends on
  which `CodePush` instance is used.
- iOS: exported method selectors aligned with the codegen protocol (`resolve:`/`reject:`, `double`
  numbers); download progress also throttled by time (frame observers do not run bridgeless);
  podspec uses `install_modules_dependencies`, `DEFINES_MODULE`, iOS 15.1, `.mm` sources.
- JS: `getNewStatusReport` / `notifyApplicationReady` resolve `null` instead of `""` natively; a
  failed status report is retried on resume as before, without mutating the cached configuration.

### Removed
- `code-push` npm dependency, App Center-specific logic, Windows (`windows/`, `windows-legacy/`),
  `rnpm` link/unlink scripts, Microsoft's Examples and test harness, vendored JWT/Base64/SSZipArchive
  copies (the pod dependencies are used, as before), the Xcode project for manual linking.
