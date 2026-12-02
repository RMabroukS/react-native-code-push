package com.facebook.react.bridge;
import java.util.Map;
public abstract class BaseJavaModule implements NativeModule {
  public BaseJavaModule() {}
  public BaseJavaModule(ReactApplicationContext c) {}
  public @javax.annotation.Nullable Map<String, Object> getConstants() { return null; }
}
