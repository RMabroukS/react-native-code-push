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
