import { NativeEventEmitter } from "react-native";
import { InstallMode } from "./constants";
import log from "./logging";
import type { NativeCodePush } from "./native";
import type { DownloadProgress, DownloadProgressCallback, LocalPackage } from "./types";

export const DOWNLOAD_PROGRESS_EVENT = "CodePushDownloadProgress";

type ReportStatusDownload = (pkg: { label: string }) => Promise<void>;

/**
 * Adds download() to remote packages and install() to local packages (beyond the metadata sent by
 * the server / stored natively).
 */
export interface PackageMixinHooks {
  /** An SDK event (download, install, restart), recorded as a breadcrumb. */
  event?(message: string): void;
  /** Called right before CodePush restarts the JS runtime. */
  beforeRestart?(): void;
}

export default function createPackageMixins(getNative: () => NativeCodePush, hooks: PackageMixinHooks = {}) {
  const event = (message: string) => {
    try {
      hooks.event?.(message);
    } catch {
      // ignore
    }
  };
  const local = {
    async install(
      this: LocalPackage,
      installMode: InstallMode = InstallMode.ON_NEXT_RESTART,
      minimumBackgroundDuration = 0,
      updateInstalledCallback?: () => void,
    ): Promise<void> {
      const NativeCodePush = getNative();
      const localPackage = this;
      const localPackageCopy = stripFunctions({ ...localPackage }); // RN deep-freezes objects sent to native in dev
      await NativeCodePush.installUpdate(localPackageCopy, installMode, minimumBackgroundDuration);
      event(`Installed ${localPackage.label} (install mode ${installMode})`);
      if (updateInstalledCallback) {
        updateInstalledCallback();
      }
      if (installMode === InstallMode.IMMEDIATE) {
        try {
          hooks.beforeRestart?.();
        } catch {
          // ignore
        }
        NativeCodePush.restartApp(false);
      } else {
        NativeCodePush.clearPendingRestart();
        localPackage.isPending = true; // Mark the package as pending since it hasn't been applied yet
      }
    },

    isPending: false, // A local package wouldn't be pending until it was installed
  };

  const remote = (reportStatusDownload?: ReportStatusDownload) => ({
    async download(this: { downloadUrl?: string; label: string }, downloadProgressCallback?: DownloadProgressCallback) {
      const NativeCodePush = getNative();
      if (!this.downloadUrl) {
        throw new Error("Cannot download an update without a download url");
      }

      let downloadProgressSubscription: { remove(): void } | undefined;
      if (downloadProgressCallback) {
        const codePushEventEmitter = new NativeEventEmitter(NativeCodePush as unknown as ConstructorParameters<typeof NativeEventEmitter>[0]);
        // Use event subscription to obtain download progress.
        downloadProgressSubscription = codePushEventEmitter.addListener(DOWNLOAD_PROGRESS_EVENT, (event) =>
          downloadProgressCallback(event as DownloadProgress),
        );
      }

      // Use the downloaded package info. Native code will save the package info
      // so that the client knows what the current package version is.
      try {
        const updatePackageCopy = stripFunctions({ ...this });
        event(`Downloading ${this.label}`);
        const downloadedPackage = await NativeCodePush.downloadUpdate(updatePackageCopy, !!downloadProgressCallback);
        event(`Downloaded ${this.label}`);

        if (reportStatusDownload) {
          reportStatusDownload(this).catch((err: unknown) => {
            log(`Report download status failed: ${err}`);
          });
        }

        return { ...(downloadedPackage as object), ...local } as unknown as LocalPackage;
      } finally {
        if (downloadProgressSubscription) {
          downloadProgressSubscription.remove();
        }
      }
    },

    isPending: false, // A remote package could never be in a pending state
  });

  return { local, remote };
}

function stripFunctions<T extends object>(obj: T): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
  Object.keys(copy).forEach((key) => {
    if (typeof copy[key] === "function") {
      delete copy[key];
    }
  });
  return copy;
}
