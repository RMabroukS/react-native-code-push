package com.facebook.react.modules.core;
public class ReactChoreographer {
  public enum CallbackType { PERF_MARKERS, DISPATCH_UI, NATIVE_ANIMATED_MODULE, TIMERS_EVENTS, IDLE_EVENT }
  public static ReactChoreographer getInstance() { return null; }
  public void postFrameCallback(CallbackType type, android.view.Choreographer.FrameCallback callback) {}
}
