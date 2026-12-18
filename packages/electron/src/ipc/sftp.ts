import { shell, type IpcMain } from 'electron';
import { mkdir, open } from 'node:fs/promises';

import { listLocalDir, previewLocalFile, readLocalFile, renameLocal, writeLocalFile, SftpManager } from '../core/ssh/sftp.js';
import { resolveReference } from '../core/secrets/onePassword.js';
import { isPermissionDenied, type SudoOp, type SudoResult } from '../core/ssh/sudo.js';
import { isCanceled } from '../core/ssh/sftpTransfer.js';
import { sudoPasswords } from './sudo.js';
import { toCommandError } from '../dto.js';
import type { GuiState } from '../state/guiState.js';

/**
 * SFTP session commands. Ported from crates/omnyssh-gui/src/commands/sftp.rs.
 * Unlike the Rust source's channel-forwarder indirection (needed there to
 * bridge a background task back across an `mpsc` channel), each handler
 * here already has its `sessionId` in scope and emits the outbound event
 * directly once its operation settles.
 */
export function registerSftpIpc(ipcMain: IpcMain, state: GuiState): void {
  // The mutating commands take the renderer's `opId` and echo it on their
  // `sftp-op-done`/`transfer-progress`: the renderer runs a batch's ops side by
  // side, so their events finish in any order and the id is what ties each one
  // back to its op.
  ipcMain.handle('sftp_open', async (_event, hostName: string) => {
    const host = state.hostByName(hostName);
    if (host === undefined) throw toCommandError(new Error(`unknown host '${hostName}'`));
    try {
      const manager = await SftpManager.connect(host);
      const id = state.allocateSessionId();
      state.registerSftp(id, manager);
      state.emit('sftp-connected', { sessionId: id, hostName });
      return id;
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // Where the browser opens: the host's default path, read from 1Password when it is
  // a reference; null when it has none.
  ipcMain.handle('sftp_default_path', async (_event, hostName: string): Promise<string | null> => {
    const host = state.hostByName(hostName);
    if (host === undefined) throw toCommandError(new Error(`unknown host '${hostName}'`));
    try {
      return host.defaultPath ? await resolveReference(host.defaultPath) : null;
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('sftp_list',(_event, sessionId: number, path: string) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    manager
      .listDir(path)
      .then((entries) => state.emit('sftp-dir-listed', { sessionId, path, entries }))
      .catch((err: Error) => state.emit('sftp-disconnected', { sessionId, reason: `ListDir failed: ${err.message}` }));
  });

  // A folder's listing handed straight back, not shown in a pane: what a drop into a
  // folder that isn't open is checked against before it could overwrite anything.
  ipcMain.handle('sftp_list_entries', async (_event, sessionId: number, path: string) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) throw toCommandError(new Error('the SFTP session is closed'));
    try {
      return await manager.listDir(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // Transfers still running, by session and op id, so `sftp_cancel` can stop them.
  const running = new Map<string, AbortController>();
  const runKey = (sessionId: number, opId: number | undefined): string => `${sessionId}:${opId ?? '-'}`;

  /** Runs one transfer: progress as `transfer-progress`, the end as `sftp-op-done` —
   *  `canceled` when `sftp_cancel` stopped it, `denied` (for the sudo retry) only when
   *  `deniable` says sudo can redo it. */
  function transfer(
    sessionId: number,
    opId: number | undefined,
    deniable: boolean,
    run: (onProgress: (done: number, total: number) => void, signal: AbortSignal) => Promise<void>
  ): void {
    const transferId = state.allocateTransferId();
    const controller = new AbortController();
    const key = runKey(sessionId, opId);
    running.set(key, controller);
    run((done, total) => state.emit('transfer-progress', { sessionId, transferId, opId, done, total }), controller.signal)
      .then(() => state.emit('sftp-op-done', { sessionId, opId, ok: true }))
      .catch((err: Error) =>
        state.emit('sftp-op-done', {
          sessionId,
          opId,
          ok: false,
          error: err.message,
          canceled: isCanceled(err) || undefined,
          denied: deniable && !isCanceled(err) ? isPermissionDenied(err) : undefined
        })
      )
      .finally(() => {
        if (running.get(key) === controller) running.delete(key);
      });
  }

  // A file or a whole folder (a path dropped from the file manager can be either): a
  // folder goes up with everything in it, as one op with one progress bar. Only a
  // file's refusal is offered to sudo, which redoes single files.
  ipcMain.handle('sftp_upload', async (_event, sessionId: number, local: string, remote: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    let isDir = false;
    try {
      isDir = await SftpManager.isLocalDir(local);
    } catch (err) {
      state.emit('sftp-op-done', { sessionId, opId, ok: false, error: (err as Error).message });
      return;
    }
    transfer(sessionId, opId, !isDir, (onProgress, signal) =>
      isDir ? manager.uploadDir(local, remote, onProgress, signal) : manager.upload(local, remote, onProgress, signal)
    );
  });

  ipcMain.handle('sftp_download', (_event, sessionId: number, local: string, remote: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    transfer(sessionId, opId, false, (onProgress, signal) => manager.download(remote, local, onProgress, signal));
  });

  // A whole folder: walks it on the host, then fetches every file below it. One op
  // and one progress bar for the folder, not one per file.
  ipcMain.handle('sftp_download_dir', (_event, sessionId: number, local: string, remote: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    transfer(sessionId, opId, false, (onProgress, signal) => manager.downloadDir(remote, local, onProgress, signal));
  });

  // Stops the named transfers; each still ends with its own `sftp-op-done` (canceled).
  ipcMain.handle('sftp_cancel', (_event, sessionId: number, opIds: number[]) => {
    for (const opId of opIds) running.get(runKey(sessionId, opId))?.abort();
  });

  /** A plain remote op: its end as `sftp-op-done`, a refusal marked for the sudo retry. */
  function remoteOp(sessionId: number, opId: number | undefined, run: (manager: SftpManager) => Promise<void>): void {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    run(manager)
      .then(() => state.emit('sftp-op-done', { sessionId, opId, ok: true }))
      .catch((err: Error) => state.emit('sftp-op-done', { sessionId, opId, ok: false, error: err.message, denied: isPermissionDenied(err) }));
  }

  ipcMain.handle('sftp_create_file', (_event, sessionId: number, path: string, opId?: number) => {
    remoteOp(sessionId, opId, (m) => m.createFile(path));
  });

  ipcMain.handle('sftp_chmod', (_event, sessionId: number, path: string, mode: number, opId?: number) => {
    remoteOp(sessionId, opId, (m) => m.chmod(path, mode));
  });

  ipcMain.handle('sftp_compress', (_event, sessionId: number, dir: string, names: string[], archive: string, opId?: number) => {
    remoteOp(sessionId, opId, (m) => m.compress(dir, names, archive));
  });

  ipcMain.handle('sftp_extract', (_event, sessionId: number, archive: string, dest: string, opId?: number) => {
    remoteOp(sessionId, opId, (m) => m.extract(archive, dest));
  });

  ipcMain.handle('sftp_mkdir', (_event, sessionId: number, path: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    manager
      .mkdir(path)
      .then(() => state.emit('sftp-op-done', { sessionId, opId, ok: true }))
      .catch((err: Error) => state.emit('sftp-op-done', { sessionId, opId, ok: false, error: err.message, denied: isPermissionDenied(err) }));
  });

  ipcMain.handle('sftp_rename', (_event, sessionId: number, from: string, to: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    manager
      .rename(from, to)
      .then(() => state.emit('sftp-op-done', { sessionId, opId, ok: true }))
      .catch((err: Error) => state.emit('sftp-op-done', { sessionId, opId, ok: false, error: err.message, denied: isPermissionDenied(err) }));
  });

  ipcMain.handle('sftp_copy', (_event, sessionId: number, from: string, to: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    manager
      .copy(from, to)
      .then(() => state.emit('sftp-op-done', { sessionId, opId, ok: true }))
      .catch((err: Error) => state.emit('sftp-op-done', { sessionId, opId, ok: false, error: err.message, denied: isPermissionDenied(err) }));
  });

  ipcMain.handle('sftp_delete', (_event, sessionId: number, path: string, opId?: number) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    manager
      .delete(path)
      .then(() => state.emit('sftp-op-done', { sessionId, opId, ok: true }))
      .catch((err: Error) => state.emit('sftp-op-done', { sessionId, opId, ok: false, error: err.message, denied: isPermissionDenied(err) }));
  });

  ipcMain.handle('sftp_read_file', async (_event, sessionId: number, path: string) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) throw toCommandError(new Error('SFTP session is no longer open'));
    try {
      return await manager.readFile(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // Unlike the other mutating sftp_* commands, this resolves/rejects its call directly
  // rather than firing a fire-and-forget `sftp-op-done` — the editor already knows what
  // it wrote and needs to know synchronously whether the save succeeded, and it re-lists
  // the pane itself afterward rather than riding the pending-op refresh queue.
  ipcMain.handle('sftp_write_file', async (_event, sessionId: number, path: string, content: string) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) throw toCommandError(new Error('SFTP session is no longer open'));
    try {
      await manager.writeFile(path, content);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('sftp_preview', (_event, sessionId: number, path: string) => {
    const manager = state.getSftp(sessionId);
    if (manager === undefined) return;
    manager
      .readPreview(path)
      .then((content) => state.emit('file-preview', { sessionId, path, content }))
      .catch(() => {
        // Mirrors the Rust source: a preview failure is silently dropped
        // (`if let Ok(content) = ...`), not surfaced as an error event.
      });
  });

  // Runs one refused action again as root (core/ssh/sudo.ts), with the password the
  // app-wide store picks (ipc/sudo.ts). Resolves with the outcome rather than rejecting,
  // so the dialog can tell a wrong password from a failed action.
  ipcMain.handle(
    'sftp_sudo',
    async (_event, sessionId: number, hostName: string, op: SudoOp, password: string | null, remember: boolean): Promise<SudoResult> => {
      const manager = state.getSftp(sessionId);
      const host = state.hostByName(hostName);
      if (manager === undefined || host === undefined) return { ok: false, reason: 'failed', message: 'SFTP session is no longer open' };
      return sudoPasswords.run(host, password, remember, (pw) => manager.sudo(op, pw));
    }
  );

  ipcMain.handle('sftp_close', (_event, sessionId: number) => {
    state.closeSftp(sessionId);
  });

  ipcMain.handle('list_local_dir', async (_event, path: string) => {
    try {
      return await listLocalDir(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('preview_local_file', async (_event, path: string) => {
    try {
      return await previewLocalFile(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('read_local_file', async (_event, path: string) => {
    try {
      return await readLocalFile(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  // This computer's side of the SFTP tab. A delete goes to the system's trash, so it
  // can be undone there.
  ipcMain.handle('local_mkdir', async (_event, path: string) => {
    try {
      await mkdir(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('local_create_file', async (_event, path: string) => {
    try {
      await (await open(path, 'wx')).close();
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('local_rename', async (_event, from: string, to: string) => {
    try {
      await renameLocal(from, to);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('local_trash', async (_event, path: string) => {
    try {
      await shell.trashItem(path);
    } catch (err) {
      throw toCommandError(err);
    }
  });

  ipcMain.handle('write_local_file', async (_event, path: string, content: string) => {
    try {
      await writeLocalFile(path, content);
    } catch (err) {
      throw toCommandError(err);
    }
  });
}
