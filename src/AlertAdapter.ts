import { Alert as RNAlert, Platform } from "react-native";
import { getNativeCodePushDialog } from "./native";

export interface DialogButton {
  text: string;
  onPress?: () => void;
}

/**
 * iOS uses React Native's Alert. Android uses the CodePushDialog native module, which also shows
 * the dialog when the app comes back to the foreground if no activity was available.
 */
export const Alert = {
  alert(title: string, message: string, buttons: DialogButton[]): void {
    if (Platform.OS !== "android") {
      RNAlert.alert(title, message, buttons);
      return;
    }

    if (buttons.length > 2) {
      throw new Error("Can only show 2 buttons for Android dialog.");
    }

    const dialog = getNativeCodePushDialog();
    if (!dialog) {
      RNAlert.alert(title, message, buttons);
      return;
    }

    const button1Text = buttons[0] ? buttons[0].text : null;
    const button2Text = buttons[1] ? buttons[1].text : null;

    dialog.showDialog(
      title,
      message,
      button1Text,
      button2Text,
      (buttonId: number) => {
        const button = buttons[buttonId];
        if (button && button.onPress) {
          button.onPress();
        }
      },
      (error: string) => {
        throw new Error(error);
      },
    );
  },
};
