package com.facebook.react.bridge;
public abstract class ReactContextBaseJavaModule extends BaseJavaModule {
  public ReactContextBaseJavaModule() {}
  public ReactContextBaseJavaModule(ReactApplicationContext reactContext) {}
  protected final ReactApplicationContext getReactApplicationContext() { return null; }
  @Deprecated protected android.app.Activity getCurrentActivity() { return null; }
}
