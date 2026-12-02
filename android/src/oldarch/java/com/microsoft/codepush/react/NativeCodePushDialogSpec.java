
/*
 * Legacy-architecture (Paper/bridge) stand-in for the class that React Native codegen generates
 * from src/specs when the app builds with newArchEnabled=true. It is the same as the generated
 * class minus `implements TurboModule`. Regenerate with `npm run codegen:check` and copy from
 * build/codegen/java when the spec changes.
 */

package com.microsoft.codepush.react;

import com.facebook.proguard.annotations.DoNotStrip;
import com.facebook.react.bridge.Callback;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import javax.annotation.Nonnull;
import javax.annotation.Nullable;

public abstract class NativeCodePushDialogSpec extends ReactContextBaseJavaModule {
  public static final String NAME = "CodePushDialog";

  public NativeCodePushDialogSpec(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @Override
  public @Nonnull String getName() {
    return NAME;
  }

  @ReactMethod
  @DoNotStrip
  public abstract void showDialog(@Nullable String title, @Nullable String message, @Nullable String button1Text, @Nullable String button2Text, Callback successCallback, Callback errorCallback);
}
