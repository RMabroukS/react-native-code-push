/**
 * Access to the native modules. `TurboModuleRegistry.get` (used by the specs) returns the
 * TurboModule on the New Architecture and falls back to `NativeModules.*` on the legacy bridge.
 */
import { NativeModules } from "react-native";
import NativeCodePushModule, { type Spec as CodePushSpec } from "./specs/NativeCodePush";
import NativeCodePushDialogModule, { type Spec as CodePushDialogSpec } from "./specs/NativeCodePushDialog";

export type NativeCodePush = CodePushSpec;
export type NativeCodePushDialog = CodePushDialogSpec;

let nativeCodePush: NativeCodePush | null =
  NativeCodePushModule ?? ((NativeModules as Record<string, unknown>).CodePush as NativeCodePush | undefined) ?? null;

export function getNativeCodePush(): NativeCodePush {
  if (!nativeCodePush) {
    throw new Error(
      "The CodePush native module is not available. Check that the package is installed and autolinked " +
        "(run `pod install` on iOS and rebuild the app).",
    );
  }
  return nativeCodePush;
}

export function hasNativeCodePush(): boolean {
  return !!nativeCodePush;
}

/** Test hook: replaces the native module (see CodePush.setUpTestDependencies). */
export function setNativeCodePush(module: NativeCodePush | null): void {
  nativeCodePush = module;
}

export function getNativeCodePushDialog(): NativeCodePushDialog | null {
  return (
    NativeCodePushDialogModule ??
    ((NativeModules as Record<string, unknown>).CodePushDialog as NativeCodePushDialog | undefined) ??
    null
  );
}
