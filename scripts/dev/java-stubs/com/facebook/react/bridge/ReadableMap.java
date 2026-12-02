package com.facebook.react.bridge;
public interface ReadableMap {
  boolean hasKey(String name); boolean isNull(String name); boolean getBoolean(String name); double getDouble(String name);
  int getInt(String name); @javax.annotation.Nullable String getString(String name); @javax.annotation.Nullable ReadableArray getArray(String name);
  @javax.annotation.Nullable ReadableMap getMap(String name); ReadableType getType(String name); ReadableMapKeySetIterator keySetIterator();
}
