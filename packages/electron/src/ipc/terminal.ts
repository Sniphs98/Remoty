import type { IpcMain } from 'electron';

import { listTerminalProfiles } from '../core/local/profiles.js';
import { withConnectProgress } from '../core/ssh/connectProgress.js';
import { toCommandError } from '../dto.js';
import type { GuiState } from '../state/guiState.js';

/**
 * Terminal (PTY) commands. Ported from
 * crates/omnyssh-gui/src/commands/terminal.rs. Raw output streams to the
 * renderer over a per-session `terminal-output-<id>` event (wired in
 * `GuiState`'s `PtyManager` constructor) rather than riding the command
 * response — see `packages/ui/src/lib/bindings.ts`'s `Channel` class.
 */
export function registerTerminalIpc(ipcMain: IpcMain, state: GuiState): void {
  ipcMain.handle('terminal_open', async (_event, hostName: string, cols: number, rows: number, progressKey?: string, oneTimePassword?: string) => {
    const saved = state.hostByName(hostName);
    if (saved === undefined) throw toCommandError(new Error(`unknown host: ${hostName}`));
    // A password typed in the tab (1Password couldn't give the host's) stands in for the
    // saved one and its 1Password reference, for this connection only.
    const host = oneTimePassword ? { ...saved, password: oneTimePassword, passwordRef: undefined } : saved;
    try {
      const id = state.allocateSessionId();
      // Each step of connecting, for the tab's "connecting" screen (`progressKey` names the tab).
      const report = (stage: object): void => {
        if (progressKey) state.emit('ssh-connect-progress', { key: progressKey, ...stage });
      };
      return await withConnectProgress(report, () => state.pty.open(id, host, cols, rows, (e) => state.emitCoreEvent(e)));
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // The shells a local tab can open on this machine (see core/local/profiles.ts).
  ipcMain.handle('terminal_profiles', async () => {
    try {
      return (await listTerminalProfiles()).map(({ id, label, kind }) => ({ id, label, kind }));
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('terminal_open_local', async (_event, profileId: string, cols: number, rows: number) => {
    try {
      const id = state.allocateSessionId();
      return await state.localPty.open(id, profileId, cols, rows, (e) => state.emitCoreEvent(e));
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // Write, resize and close serve both kinds of tab: ids come from one space, so the
  // manager that has the id answers.
  ipcMain.handle('terminal_write', (_event, sessionId: number, data: Uint8Array) => {
    if (state.localPty.has(sessionId)) state.localPty.write(sessionId, Buffer.from(data));
    else state.pty.write(sessionId, Buffer.from(data));
  });

  ipcMain.handle('terminal_resize', (_event, sessionId: number, cols: number, rows: number) => {
    if (state.localPty.has(sessionId)) state.localPty.resize(sessionId, cols, rows);
    else state.pty.resize(sessionId, cols, rows);
  });

  // The key exchange an SSH tab's connection negotiated — the tab's post-quantum badge.
  ipcMain.handle('terminal_security', (_event, sessionId: number) => {
    const security = state.pty.security(sessionId);
    return security === undefined ? null : { ...security, kex: security.kex ?? null };
  });

  ipcMain.handle('terminal_close', (_event, sessionId: number) => {
    if (state.localPty.has(sessionId)) state.localPty.close(sessionId);
    else state.pty.close(sessionId);
  });
}
