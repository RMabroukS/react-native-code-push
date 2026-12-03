
/*
 * Legacy-architecture (Paper/bridge) stand-in for the class that React Native codegen generates
 * from src/specs when the app builds with newArchEnabled=true. It is the same as the generated
 * class minus `implements TurboModule`. Regenerate with `npm run codegen:check` and copy from
 * build/codegen/java when the spec changes.
 */

package com.microsoft.codepush.react;

import com.facebook.proguard.annotations.DoNotStrip;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import javax.annotation.Nonnull;

public abstract class NativeCodePushSpec extends ReactContextBaseJavaModule {
  public static final String NAME = "CodePush";

  public NativeCodePushSpec(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @Override
  public @Nonnull String getName() {
    return NAME;
  }

  @ReactMethod
  @DoNotStrip
  public abstract void getConfiguration(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void getUpdateMetadata(double updateState, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void getNewStatusReport(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void isFailedUpdate(String packageHash, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void isFirstRun(String packageHash, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void getLatestRollbackInfo(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void setLatestRollbackInfo(String packageHash, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void downloadUpdate(ReadableMap updatePackage, boolean notifyProgress, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void installUpdate(ReadableMap updatePackage, double installMode, double minimumBackgroundDuration, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void notifyApplicationReady(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void restartApp(boolean onlyIfUpdateIsPending, Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void clearPendingRestart(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void allow(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void disallow(Promise promise);

  @ReactMethod
  @DoNotStrip
  public abstract void clearUpdates();

  @ReactMethod
  @DoNotStrip
  public abstract void recordStatusReported(ReadableMap statusReport);

  @ReactMethod
  @DoNotStrip
  public abstract void saveStatusReportForRetry(ReadableMap statusReport);

  @ReactMethod(isBlockingSynchronousMethod = true)
  @DoNotStrip
  public abstract String getTelemetryValue(String key);

  @ReactMethod(isBlockingSynchronousMethod = true)
  @DoNotStrip
  public abstract boolean setTelemetryValue(String key, String value);

  @ReactMethod
  @DoNotStrip
  public abstract void downloadAndReplaceCurrentBundle(String remoteBundleUrl);

  @ReactMethod
  @DoNotStrip
  public abstract void addListener(String eventName);

  @ReactMethod
  @DoNotStrip
  public abstract void removeListeners(double count);
}
