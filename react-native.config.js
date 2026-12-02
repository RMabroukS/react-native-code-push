// Autolinking configuration (@react-native-community/cli).
module.exports = {
  dependency: {
    platforms: {
      android: {
        // Created once per process by the generated PackageList. Requires a
        // `CodePushDeploymentKey` string resource in the app (android/app/src/main/res/values/strings.xml).
        packageInstance:
          "new CodePush(getResources().getString(R.string.CodePushDeploymentKey), getApplicationContext(), BuildConfig.DEBUG)",
      },
    },
  },
};
