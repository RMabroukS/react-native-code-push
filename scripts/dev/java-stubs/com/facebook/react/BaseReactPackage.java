package com.facebook.react;
import com.facebook.react.bridge.*;
import com.facebook.react.module.model.ReactModuleInfoProvider;
public abstract class BaseReactPackage implements ReactPackage {
  public java.util.List<NativeModule> createNativeModules(ReactApplicationContext c) { return null; }
  public java.util.List<?> createViewManagers(ReactApplicationContext c) { return null; }
  public abstract @javax.annotation.Nullable NativeModule getModule(String name, ReactApplicationContext reactContext);
  public abstract ReactModuleInfoProvider getReactModuleInfoProvider();
}
