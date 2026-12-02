package com.facebook.react.bridge;
public interface NativeModule { String getName(); default void initialize() {} default void invalidate() {} }
