/*
 * Minimal stand-in for the parts of react-native used by the library (Node tests only).
 * State lives on globalThis so that it is shared across vi.resetModules() module instances.
 */
type Listener = (...args: unknown[]) => void;

interface MockState {
  platform: { OS: "android" | "ios" };
  deviceListeners: Map<string, Set<Listener>>;
  appStateListeners: Set<Listener>;
  nativeModules: Record<string, unknown>;
}

const g = globalThis as unknown as { __rnMock?: MockState };
const state: MockState = (g.__rnMock ??= {
  platform: { OS: "android" },
  deviceListeners: new Map(),
  appStateListeners: new Set(),
  nativeModules: {},
});

export const Platform = state.platform;

export const NativeModules: Record<string, unknown> = state.nativeModules;

export const TurboModuleRegistry = {
  get<T>(name: string): T | null {
    return (NativeModules[name] as T) ?? null;
  },
  getEnforcing<T>(name: string): T {
    const m = NativeModules[name] as T;
    if (!m) throw new Error(`TurboModuleRegistry.getEnforcing(...): '${name}' could not be found.`);
    return m;
  },
};

export class NativeEventEmitter {
  addListener(eventName: string, listener: Listener) {
    if (!state.deviceListeners.has(eventName)) state.deviceListeners.set(eventName, new Set());
    state.deviceListeners.get(eventName)!.add(listener);
    return { remove: () => state.deviceListeners.get(eventName)!.delete(listener) };
  }
}

/** Test helper: emits a device event (like RCTDeviceEventEmitter.emit). */
export function __emitDeviceEvent(eventName: string, payload: unknown) {
  state.deviceListeners.get(eventName)?.forEach((l) => l(payload));
}

export const AppState = {
  currentState: "active",
  addEventListener(_type: string, listener: Listener) {
    state.appStateListeners.add(listener);
    return { remove: () => state.appStateListeners.delete(listener) };
  },
};

/** Test helper: simulates an AppState change. */
export function __setAppState(newState: string) {
  AppState.currentState = newState;
  [...state.appStateListeners].forEach((l) => l(newState));
}

export const Alert = {
  alert: (..._args: unknown[]) => {},
};

export type TurboModule = Record<string, unknown>;
