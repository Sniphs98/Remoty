/**
 * Running something as root on a host, for any feature of the app: `runSudo` runs a
 * script through `sudo` over an SSH exec channel, and `SudoPasswords` picks the
 * password (typed, remembered, or from 1Password). The SFTP tab uses it to retry an
 * action the server refused ("Permission denied"); only that action runs as root,
 * the SFTP session stays the user's own. `ipc/sudo.ts` offers the same to the UI for
 * any other place (a context menu, say) through `sudo_run`.
 *
 * The password never goes on a command line: it is written to the command's
 * stdin (`sudo -S`), and the script under sudo reads nothing from stdin itself
 * (`exec </dev/null`). Without a password, `sudo -n` is tried, which works for
 * a NOPASSWD rule and never prompts.
 */

import type { ExecResult } from '../automation/types.js';
import { readSecretCached } from '../secrets/onePassword.js';
import type { Host } from './client.js';
import { shellQuote } from './sftp.js';

/** One action to run as root — the same actions the SFTP tab sends as itself.
 *  `upload` and `write` are staged to a temp file first (see `SftpManager.sudo`). */
export type SudoOp =
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'copy'; from: string; to: string }
  | { kind: 'delete'; path: string }
  | { kind: 'mkdir'; path: string }
  | { kind: 'createFile'; path: string }
  | { kind: 'chmod'; path: string; mode: number }
  | { kind: 'upload'; local: string; remote: string }
  | { kind: 'write'; path: string; content: string };

/** Why a sudo run failed, for the dialog to react to:
 *  - `password`: sudo wants a password and none was given
 *  - `badPassword`: the given password was wrong
 *  - `notAllowed`: the user may not use sudo here (or sudo is missing, or wants a tty)
 *  - `failed`: sudo worked, the action itself failed (its message says why) */
export type SudoFailure = 'password' | 'badPassword' | 'notAllowed' | 'failed';

export type SudoResult = { ok: true } | { ok: false; reason: SudoFailure; message: string };

/** Printed (to stderr) by the script under sudo before anything else: present means
 *  sudo let us in, so a failure is the action's; absent means sudo itself refused. */
export const SUDO_MARKER = 'REMOTY_SUDO_OK';

/** The shell script (run as `sh -c <script> sh <args…>`) for each action, with its
 *  arguments. Paths travel as positional arguments, never spliced into the script.
 *  `staged` is the temp file an upload/write was put in first. Overwrite rules match
 *  the SFTP originals: a move, copy or new file refuses an existing target, a delete
 *  removes a file or a folder with its contents, and a write keeps the target's
 *  owner and mode. */
export function sudoScript(op: SudoOp, staged?: string): { script: string; args: string[] } {
  const refuseExisting = `if [ -e "$2" ] || [ -L "$2" ]; then echo "$2 already exists" >&2; exit 1; fi; `;
  switch (op.kind) {
    case 'rename':
      return { script: `${refuseExisting}mv -- "$1" "$2"`, args: [op.from, op.to] };
    case 'copy':
      return { script: `${refuseExisting}cp -Rp -- "$1" "$2"`, args: [op.from, op.to] };
    case 'delete':
      // A folder goes with everything in it, as the SFTP delete does; a symlink is
      // removed itself (rm never follows one). `/` is refused here and in the script.
      if (op.path.replace(/\/+$/, '') === '') throw new Error('refusing to delete /');
      return {
        script: `case "$1" in /|'') echo "refusing to delete $1" >&2; exit 1;; esac; rm -rf -- "$1"`,
        args: [op.path]
      };
    case 'mkdir':
      return { script: `mkdir -- "$1"`, args: [op.path] };
    case 'createFile':
      return { script: `${refuseExisting.replaceAll('$2', '$1')}: > "$1"`, args: [op.path] };
    case 'chmod':
      if (!Number.isInteger(op.mode) || op.mode < 0 || op.mode > 0o7777) throw new Error(`invalid mode ${op.mode}`);
      return { script: `chmod -- "$1" "$2"`, args: [op.mode.toString(8), op.path] };
    case 'upload':
    case 'write': {
      if (staged === undefined) throw new Error(`${op.kind} needs a staged file`);
      // `cat >` into the target rather than `mv`/`cp`: an existing file keeps its owner
      // and mode (a config file stays root's, 0644), a new one is root's with the umask.
      return { script: `cat -- "$1" > "$2"`, args: [staged, op.kind === 'upload' ? op.remote : op.path] };
    }
  }
}

/** The full remote command: `sudo` (reading the password from stdin, or `-n` when
 *  there is none) running the action's script under `sh`. `LC_ALL=C` keeps sudo's
 *  own messages in English so `classifySudoFailure` can read them. */
export function sudoCommand(script: string, args: string[], withPassword: boolean): string {
  for (const value of [script, ...args]) {
    if (value.includes('\0')) throw new Error('Path contains null bytes');
  }
  const body = `exec </dev/null; echo ${SUDO_MARKER} >&2; ${script}`;
  const sudo = withPassword ? `sudo -S -p ''` : 'sudo -n';
  return `LC_ALL=C ${sudo} -- sh -c ${shellQuote(body)} sh ${args.map(shellQuote).join(' ')}`.trimEnd();
}

/** Makes sense of a failed run's stderr. */
export function classifySudoFailure(stderr: string, exitCode: number | null | undefined): SudoResult & { ok: false } {
  const marked = stderr.includes(SUDO_MARKER);
  const text = stderr
    .split('\n')
    .filter((line) => !line.includes(SUDO_MARKER))
    .join('\n')
    .trim();
  if (marked) return { ok: false, reason: 'failed', message: text || `failed with exit status ${exitCode ?? '?'}` };
  if (/a password is required|no password was provided|a terminal is required/i.test(text) && !/incorrect password/i.test(text)) {
    return { ok: false, reason: 'password', message: 'sudo needs a password on this host.' };
  }
  if (/incorrect password|sorry, try again/i.test(text)) {
    return { ok: false, reason: 'badPassword', message: 'Wrong sudo password.' };
  }
  if (/not in the sudoers|is not allowed to|may not run sudo/i.test(text)) {
    return { ok: false, reason: 'notAllowed', message: 'Your user may not use sudo on this host.' };
  }
  if (/must have a tty/i.test(text)) {
    return { ok: false, reason: 'notAllowed', message: 'sudo on this host only works in a terminal (requiretty).' };
  }
  if (exitCode === 127 || /sudo: (command )?not found/i.test(text)) {
    return { ok: false, reason: 'notAllowed', message: 'sudo is not installed on this host.' };
  }
  return { ok: false, reason: 'failed', message: text || `sudo failed with exit status ${exitCode ?? '?'}` };
}

/** True when an SFTP error is the server refusing for lack of rights: SFTP status 3
 *  (`SSH_FX_PERMISSION_DENIED`), or a shell command (the copy) saying so. */
export function isPermissionDenied(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { code, message } = err as { code?: unknown; message?: unknown };
  if (code === 3) return true;
  return typeof message === 'string' && /permission denied|operation not permitted/i.test(message);
}

/** How long a remembered sudo password stays, counted from its last use (sudo's own
 *  default `timestamp_timeout`). */
export const SUDO_REMEMBER_MS = 15 * 60_000;

/** How long a sudo action may run (a big copy runs at disk speed, but can take a while). */
export const SUDO_TIMEOUT_MS = 6 * 60 * 60 * 1000;

/** What `runSudo` needs of an SSH connection — `SshSession.runShell`. */
export interface SudoShell {
  runShell(cmd: string, timeoutMs?: number, signal?: AbortSignal, stdin?: string): Promise<ExecResult>;
}

/**
 * Runs `script` (with `args` as `$1`…) as root on the host behind `shell`, the one
 * entry point every sudo action in the app goes through. With a password, it goes
 * to `sudo -S` on stdin; without, `sudo -n` is tried. Never throws: the result says
 * whether sudo wanted a password, refused, or the script failed.
 */
export async function runSudo(
  shell: SudoShell,
  script: string,
  args: string[],
  password: string | undefined,
  timeoutMs: number = SUDO_TIMEOUT_MS
): Promise<SudoResult> {
  try {
    const command = sudoCommand(script, args, password !== undefined);
    const result = await shell.runShell(command, timeoutMs, undefined, password !== undefined ? `${password}\n` : undefined);
    if (result.ok) return { ok: true };
    if (result.timedOut || result.exitCode === null) return { ok: false, reason: 'failed', message: result.error ?? 'sudo did not finish' };
    return classifySudoFailure(result.stderr ?? result.output, result.exitCode);
  } catch (err) {
    return { ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * sudo passwords the user chose to remember, per host — in memory only, gone after
 * `SUDO_REMEMBER_MS` without use or when the app quits. Never written to disk.
 */
export class SudoPasswordCache {
  private readonly entries = new Map<string, { password: string; expires: number }>();

  constructor(
    private readonly ttlMs: number = SUDO_REMEMBER_MS,
    private readonly now: () => number = Date.now
  ) {}

  /** The remembered password, which counts as a use (it extends the window). */
  get(key: string): string | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expires <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    entry.expires = this.now() + this.ttlMs;
    return entry.password;
  }

  has(key: string): boolean {
    const entry = this.entries.get(key);
    if (entry !== undefined && entry.expires <= this.now()) this.entries.delete(key);
    return this.entries.has(key);
  }

  set(key: string, password: string): void {
    this.entries.set(key, { password, expires: this.now() + this.ttlMs });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}

/** Where a sudo password came from — decides whether a wrong one is forgotten. */
type PasswordSource = 'typed' | 'remembered' | 'onePassword' | 'none';

/**
 * Picks the sudo password for a host, for any feature that runs something as root:
 * the one the user just typed, else the remembered one, else the host's 1Password
 * reference (`sudoPasswordRef`), else none (`sudo -n`). Remembers a typed password
 * that worked when asked to, and forgets a remembered one that turned out wrong.
 */
export class SudoPasswords {
  constructor(
    private readonly cache: SudoPasswordCache = new SudoPasswordCache(),
    private readonly readReference: (ref: string) => Promise<string> = readSecretCached
  ) {}

  /** What a sudo prompt can use without asking. */
  info(host: Pick<Host, 'name' | 'sudoPasswordRef'>): { remembered: boolean; onePassword: boolean } {
    return { remembered: this.cache.has(host.name), onePassword: Boolean(host.sudoPasswordRef) };
  }

  forget(hostName: string): void {
    this.cache.delete(hostName);
  }

  /** Runs `attempt` with the password to use (see the class comment). */
  async run(
    host: Pick<Host, 'name' | 'sudoPasswordRef'>,
    typed: string | null | undefined,
    remember: boolean,
    attempt: (password: string | undefined) => Promise<SudoResult>
  ): Promise<SudoResult> {
    let password = typed ?? undefined;
    let source: PasswordSource = password !== undefined ? 'typed' : 'none';
    if (password === undefined) {
      password = this.cache.get(host.name);
      if (password !== undefined) source = 'remembered';
    }
    if (password === undefined && host.sudoPasswordRef) {
      try {
        password = await this.readReference(host.sudoPasswordRef);
        source = 'onePassword';
      } catch (err) {
        return { ok: false, reason: 'password', message: `1Password: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    const result = await attempt(password);
    if (source === 'typed' && password !== undefined) {
      if (result.ok && remember) this.cache.set(host.name, password);
      else if (!remember) this.cache.delete(host.name);
    }
    if (!result.ok && result.reason === 'badPassword' && source === 'remembered') this.cache.delete(host.name);
    return result;
  }
}
