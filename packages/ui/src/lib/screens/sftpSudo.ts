// Pure helpers for the SFTP tab's use of the app's sudo dialog (stores/sudo.ts): what
// each refused action is called, and what is left to say once the dialog closes.

import type { SudoOpDto } from '$lib/bindings';

function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || '/';
}

function dirName(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const at = trimmed.lastIndexOf('/');
  return at <= 0 ? '/' : trimmed.slice(0, at);
}

/** The action in words — "Move “a.conf” to /etc/nginx" — and the folder it needs rights in. */
export function describeSudoOp(op: SudoOpDto): { action: string; where: string } {
  switch (op.kind) {
    case 'rename': {
      const sameDir = dirName(op.from) === dirName(op.to);
      return sameDir
        ? { action: `Rename “${baseName(op.from)}” to “${baseName(op.to)}”`, where: dirName(op.from) }
        : { action: `Move “${baseName(op.from)}”`, where: dirName(op.to) };
    }
    case 'copy':
      return { action: `Copy “${baseName(op.from)}”`, where: dirName(op.to) };
    case 'delete':
      return { action: `Delete “${baseName(op.path)}”`, where: dirName(op.path) };
    case 'mkdir':
      return { action: `Create folder “${baseName(op.path)}”`, where: dirName(op.path) };
    case 'createFile':
      return { action: `Create file “${baseName(op.path)}”`, where: dirName(op.path) };
    case 'chmod':
      return { action: `Set permissions of “${baseName(op.path)}” to ${op.mode.toString(8).padStart(3, '0')}`, where: dirName(op.path) };
    case 'upload':
      return { action: `Upload “${baseName(op.remote)}”`, where: dirName(op.remote) };
    case 'write':
      return { action: `Save “${baseName(op.path)}”`, where: dirName(op.path) };
  }
}

/** The error a closed dialog leaves behind for the actions it didn't finish. */
export function leftoverMessage(count: number, lastError: string | undefined): string | undefined {
  if (count === 0) return undefined;
  const what = count === 1 ? '1 action was' : `${count} actions were`;
  return lastError ? `${what} not done: ${lastError}` : `Permission denied — ${what} not done.`;
}
