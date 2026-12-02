# CodePush example (React Native 0.88.1, New Architecture)

A minimal app wired to `@rmabrouks/react-native-code-push` from this repository (linked from `..`
through `react-native.config.js` and `metro.config.js`, no npm install of the library needed).

What is CodePush-specific:

| File | Change |
| --- | --- |
| `android/app/src/main/java/com/codepushexample/MainApplication.kt` | `jsBundleFilePath = CodePush.getJSBundleFile(applicationContext)` |
| `android/app/src/main/res/values/strings.xml` | `CodePushServerUrl`, `CodePushDeploymentKey` |
| `android/app/src/main/AndroidManifest.xml` | cleartext allowed (example only, for a local http server) |
| `ios/CodePushExample/SceneDelegate.swift` | `import CodePush`, release `bundleURL()` returns `CodePush.bundleURL()` |
| `ios/CodePushExample/Info.plist` | `CodePushServerURL`, `CodePushDeploymentKey` |
| `App.tsx` | `codePush({ checkFrequency: MANUAL })(App)` with sync / restart / clear buttons |

## Run it

```sh
# in the repository root
npm install
# in example/
npm install
cp codepush.env.example codepush.env      # fill in server URL, deployment keys, access key
npm run codepush:configure                # writes strings.xml / Info.plist
(cd ios && pod install)
```

CodePush only applies to **release** builds (debug builds load JS from Metro):

```sh
npx react-native run-android --mode release
npx react-native run-ios --mode Release
```

On the server (CodePush Console), create two apps, e.g. `CodePushExample-android` and
`CodePushExample-ios`; their Staging deployment keys go into `codepush.env`.

## Release an update

Change `MESSAGE` in `App.tsx`, then:

```sh
npm run codepush:release:android -- --description "new text"
npm run codepush:release:ios -- --mandatory
```

`scripts/release-codepush.mjs` bundles the JS (`react-native bundle`), compiles it to Hermes bytecode
with the app's own `hermesc`, zips the `CodePush/` folder and posts it to
`<CODEPUSH_SERVER_URL>/apps/<app>/deployments/<deployment>/release` with `CODEPUSH_ACCESS_KEY`. The
target binary version is read from `versionName` (Android) / `MARKETING_VERSION` (iOS) unless you pass
`--target-binary-version`. Other options: `--deployment`, `--app`, `--rollout 50`, `--no-hermes`,
`--dry-run` (build the zip only, in `build/codepush/<platform>/`).

In the app, tap **Sync** (installs for the next restart) or **Sync and restart now**.

You can also publish from the CodePush Console (*Publish update*, project folder) instead of the script.
