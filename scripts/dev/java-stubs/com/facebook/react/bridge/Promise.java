package com.facebook.react.bridge;
public interface Promise {
  void resolve(@javax.annotation.Nullable Object value);
  void reject(String code, String message);
  void reject(Throwable throwable);
  void reject(String code, Throwable throwable);
}
