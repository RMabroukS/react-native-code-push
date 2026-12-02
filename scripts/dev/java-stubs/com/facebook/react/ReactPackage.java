package com.facebook.react;
import com.facebook.react.bridge.*;
public interface ReactPackage {
  java.util.List<NativeModule> createNativeModules(ReactApplicationContext c);
  java.util.List<?> createViewManagers(ReactApplicationContext c);
}
