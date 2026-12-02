package com.facebook.react;
// Kotlin interface with default getters (RN 0.88): reactNativeHost throws by default, reactHost returns null.
public interface ReactApplication {
  default ReactNativeHost getReactNativeHost() { throw new RuntimeException("You should not use ReactNativeHost directly in the New Architecture"); }
  default @javax.annotation.Nullable ReactHost getReactHost() { return null; }
}
