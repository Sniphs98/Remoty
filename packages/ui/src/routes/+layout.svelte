<script lang="ts">
  import '../app.css';
  import { onMount } from 'svelte';
  import { startEventBridge } from '$lib/ipc/subscribe';
  import { reloadHosts, refreshMetrics } from '$lib/ipc/commands';
  import { theme } from '$lib/stores/theme';
  import { sidebarCollapsed } from '$lib/stores/ui';
  import { sidebarMode } from '$lib/stores/sidebarMode';
  import { followSidebarMode } from '$lib/stores/navigation';
  import { terminalBlocks, terminalCopyOnSelect, terminalEngine, terminalGpu, terminalRightClick } from '$lib/stores/terminalPrefs';
  import { streamerMode } from '$lib/stores/streamer';
  import { sftpBookmarks } from '$lib/stores/sftpBookmarks';
  import { refreshInterval, driveMetricsRefresh } from '$lib/stores/settings';
  import { lastError } from '$lib/stores/notifications';
  import { followOtherWindows } from '$lib/stores/crossWindow';
  import { isSettingsWindow } from '$lib/settingsWindow';

  let { children } = $props();

  onMount(() => {
    // The Settings window only needs the prefs it shows, kept in step with the main
    // window; hosts, metrics and backend events belong to the main window.
    if (isSettingsWindow()) {
      void theme.hydrate();
      void terminalRightClick.hydrate();
      void terminalCopyOnSelect.hydrate();
      void terminalGpu.hydrate();
    void terminalEngine.hydrate();
      void terminalEngine.hydrate();
      void terminalBlocks.hydrate();
      void streamerMode.hydrate();
      void refreshInterval.hydrate();
      return followOtherWindows({ updates: false });
    }
    let stop: (() => void) | undefined;
    let disposed = false;
    const stopFollowingWindows = followOtherWindows({ updates: true });
    // Reconcile the persisted prefs with their canonical tauri-plugin-store values;
    // the synchronous localStorage mirrors already seeded the first paint (§5.1, §2).
    void theme.hydrate();
    void sidebarCollapsed.hydrate();
    const stopFollowingMode = followSidebarMode();
    void sidebarMode.hydrate();
    void terminalRightClick.hydrate();
    void terminalCopyOnSelect.hydrate();
    void terminalGpu.hydrate();
    void terminalEngine.hydrate();
    void terminalBlocks.hydrate();
    void streamerMode.hydrate();
    void refreshInterval.hydrate();
    void sftpBookmarks.hydrate();
    // Force a metric refresh on the user's interval; re-arms when the interval changes.
    const stopRefresh = driveMetricsRefresh(() => {
      void refreshMetrics().catch(() => {});
    });
    // No-op outside Tauri (e.g. a plain `vite preview`); the shell still mounts.
    // Dispose even if the layout unmounts before the subscription resolves. Start
    // the pollers only once listeners are attached, so no status event is missed.
    startEventBridge()
      .then((off) => {
        if (disposed) return off();
        stop = off;
        reloadHosts().catch((err) => lastError.set(err instanceof Error ? err.message : String(err)));
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
      stopRefresh();
      stopFollowingMode();
      stopFollowingWindows();
    };
  });
</script>

{@render children()}
