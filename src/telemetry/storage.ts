/**
 * Persistence for crash reporting and segments: small JSON documents kept by the native module in
 * files under <app files>/CodePushTelemetry/<key>.json (getTelemetryValue / setTelemetryValue,
 * synchronous). No AsyncStorage dependency.
 *
 * Every function here swallows errors: a broken native module or a corrupt file degrades to "no
 * stored data", never to an exception in the app.
 */
import type { NativeCodePush } from "../native";

export interface TelemetryStorage {
  /** Returns the stored string, or "" when there is none. */
  get(key: string): string;
  /** Stores the string ("" deletes). Returns false when it could not be stored. */
  set(key: string, value: string): boolean;
}

/** Keys used by the SDK (file names on the device). */
export const StorageKeys = {
  attributes: "attributes",
  /** Queued errors. */
  queue: "reportQueue",
  /** Queued session starts. */
  sessionQueue: "sessionQueue",
  /** The running session (read at the next launch). */
  session: "session",
  /** Read-only, computed natively: the package running now. */
  runningPackage: "runningPackage",
  /** Written by the native uncaught-exception handlers (Android/iOS). */
  nativeCrash: "nativeCrash",
} as const;

/** Storage backed by the native module; falls back to memory when the native methods are missing. */
export function createNativeStorage(getNative: () => NativeCodePush | null): TelemetryStorage {
  const memory = createMemoryStorage();
  return {
    get(key) {
      try {
        const native = getNative();
        if (native && typeof native.getTelemetryValue === "function") {
          const value = native.getTelemetryValue(key);
          return typeof value === "string" ? value : "";
        }
      } catch {
        // fall through
      }
      return memory.get(key);
    },
    set(key, value) {
      try {
        const native = getNative();
        if (native && typeof native.setTelemetryValue === "function") {
          return native.setTelemetryValue(key, value) === true;
        }
      } catch {
        return false;
      }
      return memory.set(key, value);
    },
  };
}

export function createMemoryStorage(initial: Record<string, string> = {}): TelemetryStorage & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    get: (key) => data[key] ?? "",
    set: (key, value) => {
      if (value) data[key] = value;
      else delete data[key];
      return true;
    },
  };
}

export function readJson<T>(storage: TelemetryStorage, key: string, fallback: T): T {
  try {
    const raw = storage.get(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(storage: TelemetryStorage, key: string, value: unknown): boolean {
  try {
    return storage.set(key, value === undefined || value === null ? "" : JSON.stringify(value));
  } catch {
    return false;
  }
}
