/**
 * CodePush example: shows the running update and lets you check for / install updates from your
 * code-push-server (server URL + deployment key come from strings.xml / Info.plist, see README).
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import codePush, {
  type DownloadProgress,
  type LocalPackage,
  SyncStatus,
} from '@rmabrouks/react-native-code-push';

// Change this text, then publish an update to see it arrive on the device.
const MESSAGE = 'Hello from the binary bundle';

const statusText: Record<number, string> = {
  [SyncStatus.UP_TO_DATE]: 'Up to date',
  [SyncStatus.UPDATE_INSTALLED]: 'Update installed (restart to apply)',
  [SyncStatus.UPDATE_IGNORED]: 'Update ignored',
  [SyncStatus.UNKNOWN_ERROR]: 'Error (see logs)',
  [SyncStatus.SYNC_IN_PROGRESS]: 'Sync already in progress',
  [SyncStatus.CHECKING_FOR_UPDATE]: 'Checking for update…',
  [SyncStatus.AWAITING_USER_ACTION]: 'Waiting for user…',
  [SyncStatus.DOWNLOADING_PACKAGE]: 'Downloading…',
  [SyncStatus.INSTALLING_UPDATE]: 'Installing…',
};

function App() {
  const [running, setRunning] = useState<LocalPackage | null>(null);
  const [pending, setPending] = useState<LocalPackage | null>(null);
  const [status, setStatus] = useState('Idle');
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [config, setConfig] = useState<string>('');

  const refresh = useCallback(async () => {
    setRunning(await codePush.getUpdateMetadata(codePush.UpdateState.RUNNING));
    setPending(await codePush.getUpdateMetadata(codePush.UpdateState.PENDING));
  }, []);

  useEffect(() => {
    refresh().catch(e => setStatus(String(e)));
    codePush
      .getConfiguration()
      .then(c => setConfig(`${c.serverUrl ?? '(no server URL)'} · app ${c.appVersion}`))
      .catch(e => setConfig(String(e)));
  }, [refresh]);

  const sync = async (installMode: number) => {
    setProgress(null);
    try {
      await codePush.sync(
        { installMode, mandatoryInstallMode: codePush.InstallMode.IMMEDIATE },
        s => setStatus(statusText[s] ?? String(s)),
        p => setProgress(p),
      );
    } catch (e) {
      setStatus(`Error: ${(e as Error).message}`);
    }
    await refresh();
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>CodePush example</Text>
        <Text style={styles.message}>{MESSAGE}</Text>

        <Text style={styles.label}>Server</Text>
        <Text style={styles.value}>{config}</Text>

        <Text style={styles.label}>Running</Text>
        <Text style={styles.value}>
          {running ? `${running.label} — ${running.description || 'no description'}` : 'binary bundle'}
        </Text>

        <Text style={styles.label}>Pending</Text>
        <Text style={styles.value}>{pending ? pending.label : 'none'}</Text>

        <Text style={styles.label}>Status</Text>
        <Text style={styles.value}>{status}</Text>
        {progress && (
          <Text style={styles.value}>
            {Math.round((progress.receivedBytes / Math.max(progress.totalBytes, 1)) * 100)}% of{' '}
            {progress.totalBytes} bytes
          </Text>
        )}

        <View style={styles.buttons}>
          <Button title="Sync (install on next restart)" onPress={() => sync(codePush.InstallMode.ON_NEXT_RESTART)} />
          <Button title="Sync and restart now" onPress={() => sync(codePush.InstallMode.IMMEDIATE)} />
          <Button title="Restart app" onPress={() => codePush.restartApp()} />
          <Button
            title="Clear updates"
            onPress={() => {
              codePush.clearUpdates();
              refresh();
            }}
          />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 24, paddingTop: 64 },
  title: { fontSize: 24, fontWeight: '600', marginBottom: 8 },
  message: { fontSize: 18, color: '#00AB55', marginBottom: 16 },
  label: { fontSize: 12, color: '#637381', marginTop: 12, textTransform: 'uppercase' },
  value: { fontSize: 16, color: '#212B36' },
  buttons: { marginTop: 24, gap: 12 },
});

// Manual checks from the buttons; notifyAppReady() is still called on start (marks an update good).
export default codePush({ checkFrequency: codePush.CheckFrequency.MANUAL })(App);
