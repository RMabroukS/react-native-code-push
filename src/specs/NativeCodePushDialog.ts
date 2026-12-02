/**
 * Codegen spec for the Android-only update dialog module (`CodePushDialog`).
 * iOS uses React Native's `Alert` instead (see src/AlertAdapter.ts).
 */
import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export interface Spec extends TurboModule {
  showDialog(
    title: string | null,
    message: string | null,
    button1Text: string | null,
    button2Text: string | null,
    successCallback: (buttonId: number) => void,
    errorCallback: (error: string) => void,
  ): void;
}

export default TurboModuleRegistry.get<Spec>("CodePushDialog");
