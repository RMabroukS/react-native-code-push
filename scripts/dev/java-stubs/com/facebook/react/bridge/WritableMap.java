package com.facebook.react.bridge;
public interface WritableMap extends ReadableMap {
  void putNull(String k); void putBoolean(String k, boolean v); void putDouble(String k, double v); void putInt(String k, int v);
  void putLong(String k, long v); void putString(String k, @javax.annotation.Nullable String v);
  void putArray(String k, @javax.annotation.Nullable ReadableArray v); void putMap(String k, @javax.annotation.Nullable ReadableMap v);
  void merge(ReadableMap source); WritableMap copy();
}
