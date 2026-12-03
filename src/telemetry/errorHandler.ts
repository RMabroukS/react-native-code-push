/**
 * Global JS error capture:
 *  - ErrorUtils.setGlobalHandler, chaining the previous handler (React Native's own handler shows
 *    the red box in development and terminates the app on fatal errors in release builds);
 *  - unhandled promise rejections through Hermes' rejection tracker (release builds only: React
 *    Native installs its own tracker in development, and there can only be one).
 *
 * The capture callback runs inside try/catch: a failure in the reporter never changes what the
 * previous handler sees.
 */

export type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

export interface ErrorUtilsLike {
  getGlobalHandler(): GlobalErrorHandler | undefined;
  setGlobalHandler(handler: GlobalErrorHandler): void;
}

export interface RejectionTrackerHost {
  enablePromiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, rejection: unknown) => void;
    onHandled: (id: number) => void;
  }) => void;
}

export interface CapturedError {
  name: string;
  message: string;
  stack?: string;
  isFatal: boolean;
  /** "error" (ErrorUtils) or "unhandled_rejection". */
  mechanism: "error" | "unhandled_rejection";
}

export type CaptureFn = (error: CapturedError) => void;

interface InstalledState {
  capture: CaptureFn;
  previous?: GlobalErrorHandler;
  handler: GlobalErrorHandler;
}

const STATE_KEY = "__codePushErrorHandler";

function globalState(): { [STATE_KEY]?: InstalledState } {
  return globalThis as unknown as { [STATE_KEY]?: InstalledState };
}

export function toCapturedError(error: unknown, isFatal: boolean, mechanism: CapturedError["mechanism"]): CapturedError {
  if (error instanceof Error) {
    return { name: error.name || "Error", message: String(error.message ?? ""), stack: typeof error.stack === "string" ? error.stack : undefined, isFatal, mechanism };
  }
  if (error && typeof error === "object") {
    const e = error as { name?: unknown; message?: unknown; stack?: unknown };
    if (typeof e.message === "string") {
      return { name: typeof e.name === "string" ? e.name : "Error", message: e.message, stack: typeof e.stack === "string" ? e.stack : undefined, isFatal, mechanism };
    }
    let text: string;
    try {
      text = JSON.stringify(error);
    } catch {
      text = Object.prototype.toString.call(error);
    }
    return { name: "NonError", message: text ?? "", isFatal, mechanism };
  }
  return { name: "NonError", message: String(error), isFatal, mechanism };
}

/**
 * Installs the global handler once per JS runtime. Calling it again only replaces the capture
 * callback (so a module re-evaluation, e.g. Fast Refresh, does not chain the handler twice).
 */
export function installGlobalErrorHandler(capture: CaptureFn, errorUtils: ErrorUtilsLike | undefined = getErrorUtils()): boolean {
  try {
    const state = globalState();
    if (state[STATE_KEY]) {
      state[STATE_KEY]!.capture = capture;
      return true;
    }
    if (!errorUtils || typeof errorUtils.setGlobalHandler !== "function") return false;
    const previous = typeof errorUtils.getGlobalHandler === "function" ? errorUtils.getGlobalHandler() : undefined;
    const installed: InstalledState = {
      capture,
      previous,
      handler: (error: unknown, isFatal?: boolean) => {
        try {
          installed.capture(toCapturedError(error, !!isFatal, "error"));
        } catch {
          // the reporter must never break error handling
        }
        if (typeof installed.previous === "function") {
          installed.previous(error, isFatal);
        }
      },
    };
    errorUtils.setGlobalHandler(installed.handler);
    state[STATE_KEY] = installed;
    return true;
  } catch {
    return false;
  }
}

/** Test hook: restores the previous handler. */
export function uninstallGlobalErrorHandler(errorUtils: ErrorUtilsLike | undefined = getErrorUtils()): void {
  const state = globalState();
  const installed = state[STATE_KEY];
  if (!installed) return;
  try {
    if (errorUtils && installed.previous) errorUtils.setGlobalHandler(installed.previous);
  } catch {
    // ignore
  }
  delete state[STATE_KEY];
}

/** Enables Hermes' unhandled-rejection tracking. Returns false when not available. */
export function installRejectionTracker(capture: CaptureFn, host: RejectionTrackerHost | undefined = getHermesInternal()): boolean {
  try {
    if (!host || typeof host.enablePromiseRejectionTracker !== "function") return false;
    host.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled: (_id, rejection) => {
        try {
          capture(toCapturedError(rejection, false, "unhandled_rejection"));
        } catch {
          // ignore
        }
      },
      onHandled: () => {},
    });
    return true;
  } catch {
    return false;
  }
}

function getErrorUtils(): ErrorUtilsLike | undefined {
  return (globalThis as unknown as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
}

function getHermesInternal(): RejectionTrackerHost | undefined {
  return (globalThis as unknown as { HermesInternal?: RejectionTrackerHost }).HermesInternal;
}
