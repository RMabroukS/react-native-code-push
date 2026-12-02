package com.facebook.react.bridge;
public interface WritableArray extends ReadableArray {
  void pushNull(); void pushBoolean(boolean v); void pushDouble(double v); void pushInt(int v); void pushLong(long v);
  void pushString(@javax.annotation.Nullable String v); void pushArray(@javax.annotation.Nullable ReadableArray a); void pushMap(@javax.annotation.Nullable ReadableMap m);
}
