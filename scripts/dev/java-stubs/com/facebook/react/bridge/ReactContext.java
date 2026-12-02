package com.facebook.react.bridge;
public abstract class ReactContext extends android.content.ContextWrapper {
  public ReactContext(android.content.Context base) { super(base); }
  public @javax.annotation.Nullable android.app.Activity getCurrentActivity() { return null; }
  public void addLifecycleEventListener(LifecycleEventListener l) {}
  public void removeLifecycleEventListener(LifecycleEventListener l) {}
  public void runOnUiQueueThread(Runnable r) {}
  public <T extends JavaScriptModule> T getJSModule(Class<T> c) { return null; }
  public abstract boolean isBridgeless();
}
