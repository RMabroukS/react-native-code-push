# Changelog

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
