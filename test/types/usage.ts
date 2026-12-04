/*
 * Compile-only checks (npm run typecheck): code written against the Microsoft typings still
 * type-checks with this package.
 */
import * as React from "react";
import codePush, { InstallMode, SyncStatus, type LocalPackage, type RemotePackage } from "../../src/index";

class Root extends React.Component {
  // `codePush.SyncStatus` used as a TYPE, as in the Microsoft docs.
  codePushStatusDidChange(status: codePush.SyncStatus) {
    if (status === codePush.SyncStatus.UP_TO_DATE || status === SyncStatus.UPDATE_INSTALLED) {
      return;
    }
  }
  codePushDownloadDidProgress(progress: codePush.DownloadProgress) {
    void progress.receivedBytes;
  }
  render() {
    return null;
  }
}

export const Wrapped = codePush({ checkFrequency: codePush.CheckFrequency.ON_APP_RESUME, installMode: codePush.InstallMode.ON_NEXT_RESUME })(Root);
export const Wrapped2 = codePush(Root);

export async function manual(): Promise<void> {
  const mode: codePush.InstallMode = InstallMode.IMMEDIATE;
  const update: RemotePackage | null = await codePush.checkForUpdate("key");
  if (update) {
    const local: LocalPackage = await update.download((p) => console.log(p.totalBytes));
    await local.install(mode, 10);
  }
  const status: SyncStatus = await codePush.sync({ updateDialog: true, rollbackRetryOptions: { maxRetryAttempts: 2 } });
  void status;
  const running = await codePush.getUpdateMetadata(codePush.UpdateState.RUNNING);
  void running?.label;
  codePush.allowRestart();
  codePush.disallowRestart();
  codePush.restartApp(true);
  codePush.clearUpdates();
  await codePush.notifyAppReady();
}

// 10.0.0-alpha.2: segments and crash reporting.
codePush.startCrashReporting({ enabled: true, sampleRate: 0.5 });
export const Wrapped3 = codePush({ crashReporting: false, sampleRate: 0.25 })(Root);
export function segments(): void {
  const attrs: codePush.SegmentAttributes = codePush.setAttributes({ plan: "pro", city: "Cairo", beta: true, level: 3, old: null });
  void attrs.plan;
  codePush.setSegmentAttributes({ tier: "gold" });
  const current: Record<string, string | number | boolean> = codePush.getAttributes();
  void current;
  codePush.clearAttributes();
  codePush.addBreadcrumb("Opened checkout");
  codePush.addBreadcrumb("Gallery -> Viewer", "navigation");
}

// 10.0.0-alpha.3: minimum supported version (force a store update).
async function minVersionUsage(): Promise<void> {
  const requirement: codePush.StoreUpdateRequirement | null = await codePush.getUpdateRequirement();
  if (requirement && requirement.required) {
    const url: string | null = requirement.storeUrl;
    const text: string | null = requirement.message;
    void url;
    void text;
  }
  const prompt: codePush.StoreUpdatePrompt = { title: "Update required", allowLater: true };
  const status: codePush.SyncStatus = await codePush.sync({ storeUpdatePrompt: prompt });
  if (status === codePush.SyncStatus.STORE_UPDATE_REQUIRED) {
    // the user was asked to update from the store
  }
  await codePush.sync({ storeUpdatePrompt: true });
  const update = await codePush.checkForUpdate();
  const flag: boolean | undefined = update?.storeUpdateRequired;
  void flag;
  const defaults: Required<codePush.StoreUpdatePrompt> = codePush.DEFAULT_STORE_UPDATE_PROMPT;
  void defaults;
}
void minVersionUsage;
