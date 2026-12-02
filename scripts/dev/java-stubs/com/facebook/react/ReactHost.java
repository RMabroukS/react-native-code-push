package com.facebook.react;
public interface ReactHost {
  @javax.annotation.Nullable com.facebook.react.bridge.ReactContext getCurrentReactContext();
  @javax.annotation.Nullable com.facebook.react.devsupport.interfaces.DevSupportManager getDevSupportManager();
  com.facebook.react.interfaces.TaskInterface<Void> reload(String reason);
}
