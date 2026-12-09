import type { IpcMain } from 'electron';

import { SshSession } from '../core/ssh/session.js';
import { runSudo, SudoPasswords, type SudoResult } from '../core/ssh/sudo.js';
import { toCommandError } from '../dto.js';
import type { GuiState } from '../state/guiState.js';

/** The one sudo password store of the app — shared by every feature that runs
 *  something as root (`sudo_run` here, the SFTP tab's `sftp_sudo`), so a password
 *  remembered in one place is used in the others for the same host. */
export const sudoPasswords = new SudoPasswords();

/**
 * Running something as root on a host (core/ssh/sudo.ts), for any part of the UI:
 * the renderer's sudo dialog (`components/SudoDialog.svelte`, `stores/sudo.ts`) asks
 * `sudo_info` what it can use without a prompt, then runs its actions through
 * `sudo_run` (or a feature's own command, like `sftp_sudo`).
 */
export function registerSudoIpc(ipcMain: IpcMain, state: GuiState): void {
  ipcMain.handle('sudo_info', (_event, hostName: string) => {
    const host = state.hostByName(hostName);
    if (host === undefined) throw toCommandError(new Error(`unknown host '${hostName}'`));
    return sudoPasswords.info(host);
  });

  ipcMain.handle('sudo_forget', (_event, hostName: string) => {
    sudoPasswords.forget(hostName);
  });

  // `script` runs as `sh -c <script> sh <args…>` under sudo — values belong in `args`
  // (`"$1"`…), never spliced into the script. Resolves with the outcome rather than
  // rejecting, so the dialog can tell a wrong password from a failed command.
  ipcMain.handle(
    'sudo_run',
    async (_event, hostName: string, script: string, args: string[], password: string | null, remember: boolean): Promise<SudoResult> => {
      const host = state.hostByName(hostName);
      if (host === undefined) return { ok: false, reason: 'failed', message: `unknown host '${hostName}'` };
      let session: SshSession;
      try {
        session = await SshSession.shared(host);
      } catch (err) {
        return { ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err) };
      }
      try {
        return await sudoPasswords.run(host, password, remember, (pw) => runSudo(session, script, args, pw));
      } finally {
        session.disconnect();
      }
    }
  );
}
