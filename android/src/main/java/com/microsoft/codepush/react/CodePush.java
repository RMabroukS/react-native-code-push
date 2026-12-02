package com.microsoft.codepush.react;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Resources;

import javax.annotation.Nonnull;
import javax.annotation.Nullable;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.ReactInstanceManager;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.devsupport.interfaces.DevSupportManager;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import com.facebook.react.modules.debug.interfaces.DeveloperSettings;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.util.HashMap;
import java.util.Map;
import java.lang.reflect.Method;

/**
 * The CodePush {@link com.facebook.react.ReactPackage}. Autolinking creates one instance per process
 * (see react-native.config.js). It exposes the "CodePush" and "CodePushDialog" native modules as
 * TurboModules when the app runs the New Architecture, and as legacy bridge modules otherwise.
 */
public class CodePush extends BaseReactPackage {

    private static boolean sIsRunningBinaryVersion = false;
    private static boolean sNeedToReportRollback = false;
    private static boolean sTestConfigurationFlag = false;
    private static String sAppVersion = null;

    // Process-wide: whether the running JS bundle is a freshly installed update. Static so that a
    // second CodePush instance (e.g. one created for getJSBundleFile(Context)) sees the same state.
    private static boolean sDidUpdate = false;
    // initializeUpdateAfterRestart() must run exactly once per process start (it marks a pending
    // update as "loading" and rolls back an update that never called notifyAppReady). Creating a
    // second CodePush instance must not run it again, or a good update would be rolled back.
    private static boolean sInitializedForProcess = false;

    // Process-wide, so every CodePush instance (and the native module) agrees on the bundle name even
    // if getJSBundleFile() was called on another instance or not at all.
    private static String sAssetsBundleFileName = CodePushConstants.DEFAULT_JS_BUNDLE_NAME;

    // Helper classes.
    private CodePushUpdateManager mUpdateManager;
    private CodePushTelemetryManager mTelemetryManager;
    private SettingsManager mSettingsManager;
    private CodePushTelemetryStore mTelemetryStore;

    // Crash reporting (CodePushCrashReporting / CodePushCrashSampleRate string resources).
    // null = not configured natively (JS decides; the default is on).
    private static Boolean sCrashReportingEnabled = null;
    private static Double sCrashSampleRate = null;

    // Config properties.
    private String mDeploymentKey;
    // No default server: set CodePushServerUrl in strings.xml or pass it to the constructor/builder.
    private static String mServerUrl = null;

    private Context mContext;
    private final boolean mIsDebugMode;

    private static String mPublicKey;

    private static ReactInstanceHolder mReactInstanceHolder;
    private static CodePush mCurrentInstance;

    public CodePush(String deploymentKey, Context context) {
        this(deploymentKey, context, false);
    }

    public static String getServiceUrl() {
        return mServerUrl;
    }

    public CodePush(String deploymentKey, Context context, boolean isDebugMode) {
        mContext = context.getApplicationContext();

        mUpdateManager = new CodePushUpdateManager(context.getFilesDir().getAbsolutePath());
        mTelemetryManager = new CodePushTelemetryManager(mContext);
        mDeploymentKey = deploymentKey;
        mIsDebugMode = isDebugMode;
        mSettingsManager = new SettingsManager(mContext);

        if (sAppVersion == null) {
            try {
                PackageInfo pInfo = mContext.getPackageManager().getPackageInfo(mContext.getPackageName(), 0);
                sAppVersion = pInfo.versionName;
            } catch (PackageManager.NameNotFoundException e) {
                throw new CodePushUnknownException("Unable to get package info for " + mContext.getPackageName(), e);
            }
        }

        mCurrentInstance = this;

        String publicKeyFromStrings = getCustomPropertyFromStringsIfExist("PublicKey");
        if (publicKeyFromStrings != null) mPublicKey = publicKeyFromStrings;

        String serverUrlFromStrings = getCustomPropertyFromStringsIfExist("ServerUrl");
        if (serverUrlFromStrings != null) mServerUrl = serverUrlFromStrings;

        String crashReportingFromStrings = getCustomPropertyFromStringsIfExist("CrashReporting");
        if (crashReportingFromStrings != null) {
            sCrashReportingEnabled = !"false".equalsIgnoreCase(crashReportingFromStrings.trim());
        }
        String crashSampleRateFromStrings = getCustomPropertyFromStringsIfExist("CrashSampleRate");
        if (crashSampleRateFromStrings != null) {
            try {
                sCrashSampleRate = Double.parseDouble(crashSampleRateFromStrings.trim());
            } catch (NumberFormatException e) {
                CodePushUtils.log("Ignoring invalid CodePushCrashSampleRate: " + crashSampleRateFromStrings);
            }
        }
        mTelemetryStore = new CodePushTelemetryStore(mContext);
        // Native crash marker: off only when crash reporting is explicitly disabled natively, and never
        // in debug builds (a crash there is a development crash, not a release's).
        if (!Boolean.FALSE.equals(sCrashReportingEnabled) && !isDebugMode) {
            mTelemetryStore.installCrashHandler();
        }

        clearDebugCacheIfNeeded((DevSupportManager) null);
        synchronized (CodePush.class) {
            if (!sInitializedForProcess) {
                sInitializedForProcess = true;
                initializeUpdateAfterRestart();
            }
        }
    }

    /**
     * Creates the package from resources only: the deployment key is read from the
     * {@code CodePushDeploymentKey} string resource and debug mode from the app's debuggable flag.
     */
    public CodePush(Context context) {
        this(readStringResource(context, "CodePushDeploymentKey"), context, isAppDebuggable(context));
    }

    private static String readStringResource(Context context, String name) {
        Context appContext = context.getApplicationContext();
        int resId = appContext.getResources().getIdentifier(name, "string", appContext.getPackageName());
        return resId != 0 ? appContext.getString(resId) : null;
    }

    private static boolean isAppDebuggable(Context context) {
        return (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    public CodePush(String deploymentKey, Context context, boolean isDebugMode, String serverUrl) {
        this(deploymentKey, context, isDebugMode);
        mServerUrl = serverUrl;
    }

    public CodePush(String deploymentKey, Context context, boolean isDebugMode, int publicKeyResourceDescriptor) {
        this(deploymentKey, context, isDebugMode);

        mPublicKey = getPublicKeyByResourceDescriptor(publicKeyResourceDescriptor);
    }

    public CodePush(String deploymentKey, Context context, boolean isDebugMode, String serverUrl, Integer publicKeyResourceDescriptor) {
        this(deploymentKey, context, isDebugMode);

        if (publicKeyResourceDescriptor != null) {
            mPublicKey = getPublicKeyByResourceDescriptor(publicKeyResourceDescriptor);
        }

        mServerUrl = serverUrl;
    }

    private String getPublicKeyByResourceDescriptor(int publicKeyResourceDescriptor){
        String publicKey;
        try {
            publicKey = mContext.getString(publicKeyResourceDescriptor);
        } catch (Resources.NotFoundException e) {
            throw new CodePushInvalidPublicKeyException(
                    "Unable to get public key, related resource descriptor " +
                            publicKeyResourceDescriptor +
                            " can not be found", e
            );
        }

        if (publicKey.isEmpty()) {
            throw new CodePushInvalidPublicKeyException("Specified public key is empty");
        }
        return publicKey;
    }

    private String getCustomPropertyFromStringsIfExist(String propertyName) {
        String property;
      
        String packageName = mContext.getPackageName();
        int resId = mContext.getResources().getIdentifier("CodePush" + propertyName, "string", packageName);
        
        if (resId != 0) {
            property = mContext.getString(resId);

            if (!property.isEmpty()) {
                return property;
            } else {
                CodePushUtils.log("Specified " + propertyName + " is empty");
            } 
        }

        return null;
    }

    private boolean isLiveReloadEnabled(@Nullable DevSupportManager devSupportManager) {
        // Check if we use LiveReload mode. In this case we should not remove ReactNativeDevBundle.js file
        // because we get error with trying to get this after reloading. Issue: https://github.com/microsoft/react-native-code-push/issues/1272
        {
            if (devSupportManager != null) {
                DeveloperSettings devSettings = devSupportManager.getDevSettings();
                Method[] methods = devSettings.getClass().getMethods();
                for (Method m : methods) {
                    if (m.getName().equals("isReloadOnJSChangeEnabled") || m.getName().equals("isHotModuleReplacementEnabled")) {
                        try {
                            return (boolean) m.invoke(devSettings);
                        } catch (Exception x) {
                            return false;
                        }
                    }
                }
            }
        }

        return false;
    }

    /** Kept for source compatibility (legacy architecture). */
    public void clearDebugCacheIfNeeded(@Nullable ReactInstanceManager instanceManager) {
        clearDebugCacheIfNeeded(instanceManager != null ? instanceManager.getDevSupportManager() : null);
    }

    public void clearDebugCacheIfNeeded(@Nullable DevSupportManager devSupportManager) {
        if (mIsDebugMode && mSettingsManager.isPendingUpdate(null) && !isLiveReloadEnabled(devSupportManager)) {
            // This needs to be kept in sync with https://github.com/facebook/react-native/blob/master/ReactAndroid/src/main/java/com/facebook/react/devsupport/DevSupportManager.java#L78
            File cachedDevBundle = new File(mContext.getFilesDir(), "ReactNativeDevBundle.js");
            if (cachedDevBundle.exists()) {
                cachedDevBundle.delete();
            }
        }
    }

    public boolean didUpdate() {
        return sDidUpdate;
    }

    public String getAppVersion() {
        return sAppVersion;
    }

    public String getAssetsBundleFileName() {
        return sAssetsBundleFileName;
    }

    public String getPublicKey() {
        return mPublicKey;
    }

    /**
     * Identifies the installed binary, so that updates downloaded for an older binary are discarded
     * after the app is updated from the store. Uses the CODE_PUSH_APK_BUILD_TIME resource written by
     * the optional android/codepush.gradle script when present, otherwise the time the APK was
     * installed or last updated (changes with every new APK install).
     */
    long getBinaryResourcesModifiedTime() {
        try {
            String packageName = this.mContext.getPackageName();
            int codePushApkBuildTimeId = this.mContext.getResources().getIdentifier(CodePushConstants.CODE_PUSH_APK_BUILD_TIME_KEY, "string", packageName);
            if (codePushApkBuildTimeId != 0) {
                // replace double quotes needed for correct restoration of long value from strings.xml
                // https://github.com/microsoft/cordova-plugin-code-push/issues/264
                String codePushApkBuildTime = this.mContext.getResources().getString(codePushApkBuildTimeId).replaceAll("\"","");
                return Long.parseLong(codePushApkBuildTime);
            }
            PackageInfo pInfo = mContext.getPackageManager().getPackageInfo(packageName, 0);
            return pInfo.lastUpdateTime;
        } catch (Exception e) {
            throw new CodePushUnknownException("Error in getting binary resources modified time", e);
        }
    }

    public String getPackageFolder() {
        JSONObject codePushLocalPackage = mUpdateManager.getCurrentPackage();
        if (codePushLocalPackage == null) {
            return null;
        }
        return mUpdateManager.getPackageFolderPath(codePushLocalPackage.optString("packageHash"));
    }

    @Deprecated
    public static String getBundleUrl() {
        return getJSBundleFile();
    }

    @Deprecated
    public static String getBundleUrl(String assetsBundleFileName) {
        return getJSBundleFile(assetsBundleFileName);
    }

    public Context getContext() {
        return mContext;
    }

    public String getDeploymentKey() {
        return mDeploymentKey;
    }

    public static String getJSBundleFile() {
        return CodePush.getJSBundleFile(CodePushConstants.DEFAULT_JS_BUNDLE_NAME);
    }

    public static String getJSBundleFile(String assetsBundleFileName) {
        if (mCurrentInstance == null) {
            throw new CodePushNotInitializedException("A CodePush instance has not been created yet. Have you added it to your app's list of ReactPackages? "
                    + "Create the package list (PackageList(this).packages) before calling CodePush.getJSBundleFile(), or use CodePush.getJSBundleFile(context).");
        }

        return mCurrentInstance.getJSBundleFileInternal(assetsBundleFileName);
    }

    /**
     * Same as {@link #getJSBundleFile()}, but creates the CodePush instance from resources
     * ({@link #CodePush(Context)}) if autolinking has not created it yet. Safe to call before
     * {@code PackageList(this).packages}, e.g. as {@code jsBundleFilePath} of {@code getDefaultReactHost}.
     */
    public static String getJSBundleFile(Context context) {
        return getJSBundleFile(context, CodePushConstants.DEFAULT_JS_BUNDLE_NAME);
    }

    public static String getJSBundleFile(Context context, String assetsBundleFileName) {
        synchronized (CodePush.class) {
            if (mCurrentInstance == null) {
                new CodePush(context);
            }
        }
        return getJSBundleFile(assetsBundleFileName);
    }

    public String getJSBundleFileInternal(String assetsBundleFileName) {
        sAssetsBundleFileName = assetsBundleFileName != null ? assetsBundleFileName : CodePushConstants.DEFAULT_JS_BUNDLE_NAME;
        String binaryJsBundleUrl = CodePushConstants.ASSETS_BUNDLE_PREFIX + sAssetsBundleFileName;

        String packageFilePath = null;
        try {
            packageFilePath = mUpdateManager.getCurrentPackageBundlePath(sAssetsBundleFileName);
        } catch (CodePushMalformedDataException e) {
            // We need to recover the app in case 'codepush.json' is corrupted
            CodePushUtils.log(e.getMessage());
            clearUpdates();
        }

        if (packageFilePath == null) {
            // There has not been any downloaded updates.
            CodePushUtils.logBundleUrl(binaryJsBundleUrl);
            sIsRunningBinaryVersion = true;
            return binaryJsBundleUrl;
        }

        JSONObject packageMetadata = this.mUpdateManager.getCurrentPackage();
        if (isPackageBundleLatest(packageMetadata)) {
            CodePushUtils.logBundleUrl(packageFilePath);
            sIsRunningBinaryVersion = false;
            return packageFilePath;
        } else {
            // The binary version is newer.
            sDidUpdate = false;
            if (!this.mIsDebugMode || hasBinaryVersionChanged(packageMetadata)) {
                this.clearUpdates();
            }

            CodePushUtils.logBundleUrl(binaryJsBundleUrl);
            sIsRunningBinaryVersion = true;
            return binaryJsBundleUrl;
        }
    }

    public String getServerUrl() {
        return mServerUrl;
    }

    /** CodePushCrashReporting from strings.xml: null when not set. */
    public Boolean getCrashReportingEnabled() {
        return sCrashReportingEnabled;
    }

    /** CodePushCrashSampleRate from strings.xml: null when not set. */
    public Double getCrashSampleRate() {
        return sCrashSampleRate;
    }

    CodePushTelemetryStore getTelemetryStore() {
        return mTelemetryStore;
    }

    void initializeUpdateAfterRestart() {
        // Reset the state which indicates that
        // the app was just freshly updated.
        sDidUpdate = false;

        JSONObject pendingUpdate = mSettingsManager.getPendingUpdate();
        if (pendingUpdate != null) {
            JSONObject packageMetadata = null;

            try {
                packageMetadata = this.mUpdateManager.getCurrentPackage();
            } catch (CodePushMalformedDataException e) {
                // We need to recover the app in case 'codepush.json' is corrupted
                CodePushUtils.log(e);
                clearUpdates();
                return;
            }
            if (packageMetadata == null || !isPackageBundleLatest(packageMetadata) && hasBinaryVersionChanged(packageMetadata)) {
                CodePushUtils.log("Skipping initializeUpdateAfterRestart(), binary version is newer");
                return;
            }

            try {
                boolean updateIsLoading = pendingUpdate.getBoolean(CodePushConstants.PENDING_UPDATE_IS_LOADING_KEY);
                if (updateIsLoading) {
                    // Pending update was initialized, but notifyApplicationReady was not called.
                    // Therefore, deduce that it is a broken update and rollback.
                    CodePushUtils.log("Update did not finish loading the last time, rolling back to a previous version.");
                    sNeedToReportRollback = true;
                    rollbackPackage();
                } else {
                    // There is in fact a new update running for the first
                    // time, so update the local state to ensure the client knows.
                    sDidUpdate = true;

                    // Mark that we tried to initialize the new update, so that if it crashes,
                    // we will know that we need to rollback when the app next starts.
                    mSettingsManager.savePendingUpdate(pendingUpdate.getString(CodePushConstants.PENDING_UPDATE_HASH_KEY),
                            /* isLoading */true);
                }
            } catch (JSONException e) {
                // Should not happen.
                throw new CodePushUnknownException("Unable to read pending update metadata stored in SharedPreferences", e);
            }
        }
    }

    void invalidateCurrentInstance() {
        mCurrentInstance = null;
    }

    boolean isDebugMode() {
        return mIsDebugMode;
    }

    boolean isRunningBinaryVersion() {
        return sIsRunningBinaryVersion;
    }

    private boolean isPackageBundleLatest(JSONObject packageMetadata) {
        try {
            Long binaryModifiedDateDuringPackageInstall = null;
            String binaryModifiedDateDuringPackageInstallString = packageMetadata.optString(CodePushConstants.BINARY_MODIFIED_TIME_KEY, null);
            if (binaryModifiedDateDuringPackageInstallString != null) {
                binaryModifiedDateDuringPackageInstall = Long.parseLong(binaryModifiedDateDuringPackageInstallString);
            }
            String packageAppVersion = packageMetadata.optString("appVersion", null);
            long binaryResourcesModifiedTime = this.getBinaryResourcesModifiedTime();
            return binaryModifiedDateDuringPackageInstall != null &&
                    binaryModifiedDateDuringPackageInstall == binaryResourcesModifiedTime &&
                    (isUsingTestConfiguration() || sAppVersion.equals(packageAppVersion));
        } catch (NumberFormatException e) {
            throw new CodePushUnknownException("Error in reading binary modified date from package metadata", e);
        }
    }

    private boolean hasBinaryVersionChanged(JSONObject packageMetadata) {
        String packageAppVersion = packageMetadata.optString("appVersion", null);
        return !sAppVersion.equals(packageAppVersion);
    }

    boolean needToReportRollback() {
        return sNeedToReportRollback;
    }

    public static void overrideAppVersion(String appVersionOverride) {
        sAppVersion = appVersionOverride;
    }

    private void rollbackPackage() {
        JSONObject failedPackage = mUpdateManager.getCurrentPackage();
        mSettingsManager.saveFailedUpdate(failedPackage);
        mUpdateManager.rollbackPackage();
        mSettingsManager.removePendingUpdate();
    }

    public void setNeedToReportRollback(boolean needToReportRollback) {
        CodePush.sNeedToReportRollback = needToReportRollback;
    }

    /* The below 3 methods are used for running tests.*/
    public static boolean isUsingTestConfiguration() {
        return sTestConfigurationFlag;
    }

    public void setDeploymentKey(String deploymentKey) {
        mDeploymentKey = deploymentKey;
    }

    public static void setUsingTestConfiguration(boolean shouldUseTestConfiguration) {
        sTestConfigurationFlag = shouldUseTestConfiguration;
    }

    public void clearUpdates() {
        mUpdateManager.clearUpdates();
        mSettingsManager.removePendingUpdate();
        mSettingsManager.removeFailedUpdates();
    }

    public static void setReactInstanceHolder(ReactInstanceHolder reactInstanceHolder) {
        mReactInstanceHolder = reactInstanceHolder;
    }

    static ReactInstanceManager getReactInstanceManager() {
        if (mReactInstanceHolder == null) {
            return null;
        }
        return mReactInstanceHolder.getReactInstanceManager();
    }

    @Nullable
    @Override
    public NativeModule getModule(@Nonnull String name, @Nonnull ReactApplicationContext reactContext) {
        if (CodePushNativeModule.NAME.equals(name)) {
            return new CodePushNativeModule(reactContext, this, mUpdateManager, mTelemetryManager, mSettingsManager);
        }
        if (CodePushDialog.NAME.equals(name)) {
            return new CodePushDialog(reactContext);
        }
        return null;
    }

    @Nonnull
    @Override
    public ReactModuleInfoProvider getReactModuleInfoProvider() {
        final boolean isTurboModule = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED;
        return () -> {
            Map<String, ReactModuleInfo> moduleInfos = new HashMap<>();
            moduleInfos.put(CodePushNativeModule.NAME, new ReactModuleInfo(
                    CodePushNativeModule.NAME,
                    CodePushNativeModule.class.getName(),
                    false, // canOverrideExistingModule
                    false, // needsEagerInit
                    false, // isCxxModule
                    isTurboModule));
            moduleInfos.put(CodePushDialog.NAME, new ReactModuleInfo(
                    CodePushDialog.NAME,
                    CodePushDialog.class.getName(),
                    false,
                    false,
                    false,
                    isTurboModule));
            return moduleInfos;
        };
    }
}
