// Pure event->store routing (tech-gui.md §3.5). Kept free of the Tauri runtime
// so it is unit-testable; `subscribe.ts` wires these to the generated events.

import { get } from 'svelte/store';
import type {
  AutomationCompleted,
  AutomationFailed,
  AutomationStarted,
  AutomationNodeResult,
  AutomationNodeStarted,
  AutomationNodeProgress,
  ConnectionStatusDto,
  FilePreview,
  HostDto,
  KeySetupComplete,
  KeySetupFailed,
  KeySetupProgress,
  KeySetupRollback,
  MetricsDto,
  ServiceDto,
  SftpConnected,
  SftpDirListed,
  SftpDisconnected,
  SftpOpDone,
  TransferProgressDto,
  ZshInstallComplete,
  ZshInstallFailed,
  ZshInstallProgress
} from '$lib/bindings';
import { reduceZshComplete, reduceZshFailed, reduceZshProgress, zshInstall } from '$lib/stores/zshInstall';
import {
  automationRun,
  endActiveRun,
  reduceAutomationCompleted,
  reduceAutomationFailed,
  reduceNodeResult,
  reduceNodeStarted,
  reduceNodeProgress
} from '$lib/stores/automations';
import { hosts } from '$lib/stores/hosts';
import { statuses } from '$lib/stores/statuses';
import { metrics, mergeMetrics } from '$lib/stores/metrics';
import { hostCache } from '$lib/stores/hostCache';
import { services } from '$lib/stores/services';
import { sessions } from '$lib/stores/sessions';
import { sftp } from '$lib/stores/sftp';
import { closeSession } from '$lib/stores/navigation';
import { lastError } from '$lib/stores/notifications';
import {
  keySetup,
  reduceComplete,
  reduceFailed,
  reduceProgress,
  reduceRollback
} from '$lib/stores/keySetup';
import { offerUpdate, updateDownloaded, updateDownloadProgress } from '$lib/stores/update';
import type { UpdateAvailable, UpdateDownloadProgress, UpdateDownloaded } from '$lib/bindings';

export function applyHostsLoaded(payload: HostDto[]): void {
  hosts.set(payload);
  // Drop status/metrics for hosts that are gone, so a name reused by a new host
  // never inherits the old host's stale sample.
  const names = new Set(payload.map((h) => h.name));
  const prune = <V>(m: Map<string, V>) => new Map([...m].filter(([name]) => names.has(name)));
  statuses.update(prune);
  metrics.update(prune);
  services.update(prune);
}

export function applyHostStatusChanged(payload: {
  hostName: string;
  status: ConnectionStatusDto;
}): void {
  statuses.update((m) => new Map(m).set(payload.hostName, payload.status));
}

export function applyMetricsUpdated(payload: { hostName: string; metrics: MetricsDto }): void {
  metrics.update((m) => new Map(m).set(payload.hostName, mergeMetrics(m.get(payload.hostName), payload.metrics)));
  hostCache.record(payload.hostName, payload.metrics.osInfo);
}

export function applyServicesDetected(payload: { hostName: string; services: ServiceDto[] }): void {
  services.update((m) =>
    new Map(m).set(payload.hostName, { kind: 'detected', services: payload.services })
  );
}

export function applyServicesFailed(payload: { hostName: string; message: string }): void {
  services.update((m) => new Map(m).set(payload.hostName, { kind: 'failed', message: payload.message }));
}

// A terminal's remote shell exited or its connection dropped (tech-gui.md §3.4). The
// backend already tore down its session; drop the matching tab (by its backend id).
// A user-initiated close never emits this, so there is no double-teardown.
//
// An instant-fail connect can emit terminal-exited before terminalOpen resolves, so
// the tab has no termId yet: park the id and let the tab reconcile once it records
// its backend id (`terminalDidExit`), rather than stranding a dead tab open.
const exitedBeforeMapped = new Set<number>();

// A terminal that isn't a sidebar tab at all — e.g. the SFTP view's embedded drawer
// terminal (SftpTerminalDrawer.svelte) — has no `sessions` entry for
// applyTerminalExited to find, so it would otherwise just fall into
// exitedBeforeMapped and sit there unconsumed forever, with nothing ever telling that
// component its shell exited. `onOrphanTerminalExit` is the same one-shot-notification
// idea as `terminalDidExit`, generalized to an arbitrary callback instead of a specific
// tab's close.
const orphanExitListeners = new Map<number, () => void>();

export function applyTerminalExited(sessionId: number): void {
  const target = get(sessions).find((s) => s.termId === sessionId);
  if (target) {
    closeSession(target.id);
    return;
  }
  const listener = orphanExitListeners.get(sessionId);
  if (listener) {
    orphanExitListeners.delete(sessionId);
    listener();
    return;
  }
  exitedBeforeMapped.add(sessionId);
}

/** Whether backend session `termId` already exited before its tab recorded it (the
 *  fast-fail race); consumes the pending flag. Called right after a tab sets termId. */
export function terminalDidExit(termId: number): boolean {
  return exitedBeforeMapped.delete(termId);
}

/** Registers `cb` to fire once when `termId`'s shell exits, for a terminal with no
 *  `sessions` tab of its own. Covers the same fast-fail race `terminalDidExit` guards
 *  against (call this right after `terminalOpen` resolves with the id): if the exit
 *  already arrived and got parked, `cb` fires immediately instead of being registered. */
export function onOrphanTerminalExit(termId: number, cb: () => void): void {
  if (terminalDidExit(termId)) {
    cb();
    return;
  }
  orphanExitListeners.set(termId, cb);
}

/** Cancels a pending `onOrphanTerminalExit` registration — call when the caller is
 *  tearing down `termId` itself (e.g. the user closed the drawer), so a later, unrelated
 *  reuse of a numeric id can never fire a stale callback. */
export function offOrphanTerminalExit(termId: number): void {
  orphanExitListeners.delete(termId);
}

// SFTP events (tech-gui.md §3.4/§4.3). Each carries the backend session id the sftp
// store is keyed by, so the per-session forwarder's stamping routes it to the right
// tab with no path-based guessing. `SftpView` mirrors the store status to the sidebar.
export function applySftpConnected(payload: SftpConnected): void {
  sftp.setStatus(payload.sessionId, 'connected');
}

export function applySftpDirListed(payload: SftpDirListed): void {
  sftp.listing(payload.sessionId, 'remote', payload.path, payload.entries);
}

export function applySftpOpDone(payload: SftpOpDone): void {
  sftp.opDone(payload.sessionId, payload.ok, payload.error ?? undefined, payload.opId, payload.denied ?? false, payload.canceled ?? false);
}

// The core emits `sftp-disconnected` on a listing error, not a hard teardown (§4.3);
// surface the reason but keep the tab — the user closes it explicitly.
export function applySftpDisconnected(payload: SftpDisconnected): void {
  sftp.sessionError(payload.sessionId, payload.reason);
}

export function applyFilePreview(payload: FilePreview): void {
  sftp.setPreview(payload.sessionId, { path: payload.path, content: payload.content });
}

export function applyTransferProgress(payload: TransferProgressDto): void {
  sftp.progress(payload.sessionId, payload);
}

// Auto key-setup events (tech-gui.md §4.2/§4.3). Progress advances only the active
// host's run; a terminal outcome always shows for its host. The card refresh on
// completion is driven by the progress panel component (an ipc call), so this stays a
// pure store update.
export function applyKeySetupProgress(payload: KeySetupProgress): void {
  keySetup.update((run) => reduceProgress(run, payload.hostName, payload.step));
}

export function applyKeySetupComplete(payload: KeySetupComplete): void {
  keySetup.set(reduceComplete(payload.hostName, payload.keyPath));
}

export function applyKeySetupFailed(payload: KeySetupFailed): void {
  keySetup.set(reduceFailed(payload.hostName, payload.error));
}

export function applyKeySetupRollback(payload: KeySetupRollback): void {
  keySetup.set(reduceRollback(payload.hostName, payload.result));
}

export function applyZshInstallProgress(payload: ZshInstallProgress): void {
  zshInstall.update((run) => reduceZshProgress(run, payload.hostName, payload.step));
}

export function applyZshInstallComplete(payload: ZshInstallComplete): void {
  zshInstall.update((run) => reduceZshComplete(run, payload.hostName, payload.result));
}

export function applyZshInstallFailed(payload: ZshInstallFailed): void {
  zshInstall.update((run) => reduceZshFailed(run, payload.hostName, payload.error, payload.canceled ?? false));
}

// Snippets/Automation-run events. Mirrors key setup's shape: progress advances only the
// active automation's run, a terminal outcome always lands (dismissed or not) so a reopen
// (or the automations list's own "last run" state, if one is ever added) reflects it.
export function applyAutomationStarted(_payload: AutomationStarted): void {
  // No store change needed — beginAutomationRun() (called by the UI the moment `run_automation`
  // fires) already opened the panel; this event is here for symmetry/future use
  // (e.g. a toast) rather than driving state today.
}

export function applyAutomationNodeStarted(payload: AutomationNodeStarted): void {
  automationRun.update((run) => reduceNodeStarted(run, payload.automationName, payload.nodeId, payload.label));
}

export function applyAutomationNodeResult(payload: AutomationNodeResult): void {
  // Strip `automationName` — it's routing information (which run this belongs to), not
  // part of the NodeResultDto the store keeps.
  const { automationName, ...result } = payload;
  automationRun.update((run) => reduceNodeResult(run, automationName, result));
}

export function applyAutomationNodeProgress(payload: AutomationNodeProgress): void {
  automationRun.update((run) => reduceNodeProgress(run, payload.automationName, payload.nodeId, payload.message));
}

export function applyAutomationCompleted(payload: AutomationCompleted): void {
  endActiveRun(payload.automationName);
  automationRun.update((run) => reduceAutomationCompleted(payload.automationName, payload.results, run));
}

export function applyAutomationFailed(payload: AutomationFailed): void {
  endActiveRun(payload.automationName);
  automationRun.set(reduceAutomationFailed(payload.automationName, payload.error));
}

// A newer release found by the startup check (tech-gui.md §4.3) → the update banner.
export function applyUpdateAvailable(payload: UpdateAvailable): void {
  offerUpdate(payload.info);
}

export function applyUpdateDownloadProgress(payload: UpdateDownloadProgress): void {
  updateDownloadProgress(payload);
}

export function applyUpdateDownloaded(payload: UpdateDownloaded): void {
  updateDownloaded(payload.version);
}

export function applyError(message: string): void {
  lastError.set(message);
}
