package com.facebook.react.bridge;
public class WritableNativeMap implements WritableMap {
  public WritableNativeMap() {}
  public boolean hasKey(String n) { return false; } public boolean isNull(String n) { return false; } public boolean getBoolean(String n) { return false; }
  public double getDouble(String n) { return 0; } public int getInt(String n) { return 0; } public String getString(String n) { return null; }
  public ReadableArray getArray(String n) { return null; } public ReadableMap getMap(String n) { return null; } public ReadableType getType(String n) { return null; }
  public ReadableMapKeySetIterator keySetIterator() { return null; }
  public void putNull(String k) {} public void putBoolean(String k, boolean v) {} public void putDouble(String k, double v) {} public void putInt(String k, int v) {}
  public void putLong(String k, long v) {} public void putString(String k, String v) {} public void putArray(String k, ReadableArray v) {} public void putMap(String k, ReadableMap v) {}
  public void merge(ReadableMap s) {} public WritableMap copy() { return this; }
}
