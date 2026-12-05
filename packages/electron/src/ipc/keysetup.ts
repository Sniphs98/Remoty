import type { IpcMain } from 'electron';

import { loadHosts, saveHosts } from '../core/config/hosts.js';
import type { Host } from '../core/ssh/client.js';
import { ALL_STEPS, setupKeyForHost, stepDescription, stepIndex, type KeySetupStep } from '../core/ssh/keySetup.js';
import { SshSession } from '../core/ssh/session.js';
import {
  checkKeyUpgrade,
  readCurrentKey,
  upgradeKeyForHost,
  upgradeStepDescription,
  upgradeStepIndex,
  UPGRADE_STEPS,
  type KeyUpgradeStep
} from '../core/ssh/keyUpgrade.js';
import { toCommandError } from '../dto.js';
import type { GuiState } from '../state/guiState.js';

/**
 * Auto SSH key-setup command. Ported from
 * crates/omnyssh-gui/src/commands/keysetup.rs. Fire-and-forget: the flow
 * runs in the background and reports via `key-setup-*` events. One run at
 * a time (`GuiState.tryBeginKeySetup`), so two runs never race a
 * `hosts.toml` write.
 */
export function registerKeySetupIpc(ipcMain: IpcMain, state: GuiState): void {
  ipcMain.handle('start_key_setup', (_event, hostName: string, disablePasswordAuth: boolean) => {
    const host = state.hostByName(hostName);
    if (host === undefined) throw toCommandError(new Error(`unknown host '${hostName}'`));
    try {
      state.tryBeginKeySetup(hostName);
    } catch (err) {
      throw toCommandError(err);
    }
    void runKeySetup(state, host, disablePasswordAuth);
  });

  // The type of each host's key file (`ssh-ed25519`, `ssh-mldsa44-ed25519`, …), by
  // host name, for hosts that have one — the dashboard marks the ones that aren't
  // post-quantum. Local files only: no connection.
  ipcMain.handle('host_key_types', async () => {
    const entries = await Promise.all(
      state.hostDtos().map(async (dto) => {
        const host = state.hostByName(dto.name);
        if (host?.identityFile === undefined) return undefined;
        const { type } = await readCurrentKey(host.identityFile);
        return [dto.name, type ?? null] as const;
      })
    );
    return Object.fromEntries(entries.filter((e) => e !== undefined));
  });

  // Whether `hostName`'s server takes a post-quantum key: signs in (sharing the
  // connection the dashboard already has, if any) and reads what the server announced.
  ipcMain.handle('key_upgrade_check', async (_event, hostName: string) => {
    const host = state.hostByName(hostName);
    if (host === undefined) throw toCommandError(new Error(`unknown host '${hostName}'`));
    try {
      const session = await SshSession.shared(host);
      try {
        const check = await checkKeyUpgrade(host, session);
        return { ...check, keyType: check.keyType ?? null, serverVersion: check.serverVersion ?? null };
      } finally {
        session.disconnect();
      }
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // Replace the host's key with an ML-DSA-44 + Ed25519 one. Reports through the same
  // `key-setup-*` events as a first key setup, so the same progress panel shows it.
  ipcMain.handle('start_key_upgrade', (_event, hostName: string, removeOldKey: boolean) => {
    const host = state.hostByName(hostName);
    if (host === undefined) throw toCommandError(new Error(`unknown host '${hostName}'`));
    // The new key path is saved in hosts.toml, which holds manual hosts only — on an
    // imported host it would be lost, with the old key already gone from the server.
    if (host.source !== 'manual') throw toCommandError(new Error(`'${hostName}' comes from ~/.ssh/config; edit it in Remoty first to upgrade its key`));
    try {
      state.tryBeginKeySetup(hostName);
    } catch (err) {
      throw toCommandError(err);
    }
    void runKeyUpgrade(state, host, removeOldKey);
  });
}

async function runKeyUpgrade(state: GuiState, host: Host, removeOldKey: boolean): Promise<void> {
  try {
    let session: SshSession;
    try {
      session = await SshSession.connect(host);
    } catch (e) {
      state.emit('key-setup-failed', { hostName: host.name, error: `Connection failed: ${(e as Error).message}` });
      return;
    }
    try {
      const result = await upgradeKeyForHost(host, session, removeOldKey, (step: KeyUpgradeStep) => {
        state.emit('key-setup-progress', {
          hostName: host.name,
          step: { index: upgradeStepIndex(step), total: UPGRADE_STEPS.length, description: upgradeStepDescription(step) }
        });
      });
      // Persist BEFORE emitting, as for a first setup. Password settings are untouched.
      await persistKey(host.name, result.keyPath, false);
      state.emit('key-setup-complete', { hostName: host.name, keyPath: result.keyPath });
    } catch (e) {
      state.emit('key-setup-failed', { hostName: host.name, error: (e as Error).message });
    } finally {
      session.disconnect();
    }
  } finally {
    state.endKeySetup();
  }
}

async function runKeySetup(state: GuiState, host: Host, disablePasswordAuth: boolean): Promise<void> {
  try {
    let passwordSession: SshSession;
    try {
      passwordSession = await SshSession.connect(host);
    } catch (e) {
      state.emit('key-setup-failed', { hostName: host.name, error: `Connection failed: ${(e as Error).message}` });
      return;
    }

    try {
      const result = await setupKeyForHost(host, passwordSession, disablePasswordAuth, (step: KeySetupStep) => {
        state.emit('key-setup-progress', {
          hostName: host.name,
          step: { index: stepIndex(step), total: ALL_STEPS.length, description: stepDescription(step) }
        });
      });

      // Key generated, copied, and verified either way — the card should show
      // `hasKey`. Whether password auth actually got disabled is `machine
      // .passwordDisabled` itself now, not inferred from the terminal state
      // (a user who declined to disable it also ends in `success`). Persist
      // BEFORE emitting so a following `reload_hosts` observes the write.
      await persistKey(host.name, result.keyPath, result.passwordDisabled);
      state.emit('key-setup-complete', { hostName: host.name, keyPath: result.keyPath });
    } catch (e) {
      state.emit('key-setup-failed', { hostName: host.name, error: (e as Error).message });
    } finally {
      passwordSession.disconnect();
    }
  } finally {
    state.endKeySetup();
  }
}

/** Writes the generated key onto the manual host in `hosts.toml`: sets
 *  `identityFile` + `keySetupDate`, and — only when password auth was
 *  actually disabled — marks `passwordAuthDisabled` and drops the stored
 *  password (key auth supersedes it). Only manual hosts live in
 *  `hosts.toml`, so an SSH-config name is a no-op. */
async function persistKey(hostName: string, keyPath: string, passwordDisabled: boolean): Promise<void> {
  const hosts = await loadHosts();
  const host = hosts.find((h) => h.name === hostName);
  if (host === undefined) return;
  host.identityFile = keyPath;
  host.keySetupDate = new Date().toISOString();
  if (passwordDisabled) {
    host.passwordAuthDisabled = true;
    host.password = undefined;
    // Nothing would accept it any more — and resolving it would prompt 1Password on every connect.
    host.passwordRef = undefined;
  }
  await saveHosts(hosts);
}
