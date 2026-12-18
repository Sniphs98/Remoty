import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ExecResult } from '../automation/types.js';
import {
  classifySudoFailure,
  runSudo,
  SudoPasswords,
  type SudoResult,
  type SudoShell,
  isPermissionDenied,
  SUDO_MARKER,
  sudoCommand,
  SudoPasswordCache,
  sudoScript,
  type SudoOp
} from './sudo.js';

describe('sudoCommand', () => {
  it('reads the password from stdin, with no prompt, and keeps paths out of the script', () => {
    const { script, args } = sudoScript({ kind: 'rename', from: '/etc/a b', to: "/etc/o'brien" });
    const cmd = sudoCommand(script, args, true);
    expect(cmd.startsWith("LC_ALL=C sudo -S -p '' -- sh -c '")).toBe(true);
    expect(cmd).toContain(SUDO_MARKER);
    expect(cmd).toContain(`'/etc/a b'`);
    expect(cmd).toContain(`'/etc/o'\\''brien'`);
  });

  it('uses sudo -n when there is no password, so it never prompts', () => {
    const { script, args } = sudoScript({ kind: 'mkdir', path: '/srv/new' });
    expect(sudoCommand(script, args, false).startsWith('LC_ALL=C sudo -n -- sh -c ')).toBe(true);
  });

  it('refuses null bytes', () => {
    const { script, args } = sudoScript({ kind: 'delete', path: '/tmp/x\0y' });
    expect(() => sudoCommand(script, args, false)).toThrow(/null bytes/);
  });

  it('needs a staged file for an upload or a write', () => {
    expect(() => sudoScript({ kind: 'write', path: '/etc/x', content: 'y' })).toThrow(/staged/);
  });
});

// The scripts run under sudo on the host; here they run under the local `sh` as this
// user, which exercises everything but sudo itself.
describe('sudoScript, run by sh', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'remoty-sudo-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(op: SudoOp, staged?: string): { ok: boolean; stderr: string } {
    const { script, args } = sudoScript(op, staged);
    try {
      execFileSync('sh', ['-c', script, 'sh', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      return { ok: true, stderr: '' };
    } catch (e) {
      return { ok: false, stderr: String((e as { stderr?: Buffer }).stderr ?? '') };
    }
  }

  it('moves a file and refuses an existing target', () => {
    writeFileSync(join(dir, 'a'), 'A');
    writeFileSync(join(dir, 'b'), 'B');
    expect(run({ kind: 'rename', from: join(dir, 'a'), to: join(dir, 'b') })).toMatchObject({ ok: false });
    expect(readFileSync(join(dir, 'b'), 'utf-8')).toBe('B');
    expect(run({ kind: 'rename', from: join(dir, 'a'), to: join(dir, '-c d') }).ok).toBe(true);
    expect(readFileSync(join(dir, '-c d'), 'utf-8')).toBe('A');
  });

  it('does not nest a folder moved onto an existing folder', () => {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'dst'));
    expect(run({ kind: 'rename', from: join(dir, 'src'), to: join(dir, 'dst') }).ok).toBe(false);
    expect(existsSync(join(dir, 'dst', 'src'))).toBe(false);
  });

  it('copies a folder recursively', () => {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'f'), 'F');
    expect(run({ kind: 'copy', from: join(dir, 'src'), to: join(dir, 'dst') }).ok).toBe(true);
    expect(readFileSync(join(dir, 'dst', 'f'), 'utf-8')).toBe('F');
  });

  it('deletes a file, or a folder with everything in it, but not what a link points to', () => {
    writeFileSync(join(dir, 'f'), 'F');
    mkdirSync(join(dir, 'full'));
    writeFileSync(join(dir, 'full', 'x'), 'x');
    mkdirSync(join(dir, 'kept'));
    writeFileSync(join(dir, 'kept', 'y'), 'y');
    symlinkSync(join(dir, 'kept'), join(dir, 'link'));
    expect(run({ kind: 'delete', path: join(dir, 'f') }).ok).toBe(true);
    expect(run({ kind: 'delete', path: join(dir, 'full') }).ok).toBe(true);
    expect(run({ kind: 'delete', path: join(dir, 'link') }).ok).toBe(true);
    expect(existsSync(join(dir, 'f'))).toBe(false);
    expect(existsSync(join(dir, 'full'))).toBe(false);
    expect(existsSync(join(dir, 'link'))).toBe(false);
    expect(existsSync(join(dir, 'kept', 'y'))).toBe(true);
  });

  it('refuses to delete /', () => {
    expect(() => sudoScript({ kind: 'delete', path: '/' })).toThrow(/refusing/);
    expect(() => sudoScript({ kind: 'delete', path: '//' })).toThrow(/refusing/);
  });

  it('creates an empty file, but not over an existing one', () => {
    writeFileSync(join(dir, 'there'), 'keep');
    expect(run({ kind: 'createFile', path: join(dir, 'new.txt') }).ok).toBe(true);
    expect(readFileSync(join(dir, 'new.txt'), 'utf-8')).toBe('');
    expect(run({ kind: 'createFile', path: join(dir, 'there') }).ok).toBe(false);
    expect(readFileSync(join(dir, 'there'), 'utf-8')).toBe('keep');
  });

  it('sets permission bits', () => {
    writeFileSync(join(dir, 'script.sh'), '');
    expect(run({ kind: 'chmod', path: join(dir, 'script.sh'), mode: 0o750 }).ok).toBe(true);
    // Windows (Git Bash's sh) keeps no Unix modes: the script runs, the bits aren't kept.
    if (process.platform !== 'win32') expect(lstatSync(join(dir, 'script.sh')).mode & 0o7777).toBe(0o750);
    expect(() => sudoScript({ kind: 'chmod', path: '/x', mode: 0o10000 })).toThrow(/invalid mode/);
  });

  it('creates a folder', () => {
    expect(run({ kind: 'mkdir', path: join(dir, 'new') }).ok).toBe(true);
    expect(lstatSync(join(dir, 'new')).isDirectory()).toBe(true);
  });

  it('writes into an existing file in place, keeping its mode', () => {
    const target = join(dir, 'conf');
    writeFileSync(target, 'old');
    chmodSync(target, 0o640);
    const staged = join(dir, 'staged');
    writeFileSync(staged, 'new content');
    expect(run({ kind: 'write', path: target, content: 'ignored' }, staged).ok).toBe(true);
    expect(readFileSync(target, 'utf-8')).toBe('new content');
    // Windows has no POSIX modes to keep (the host this runs on is always POSIX).
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o640);
  });

  it('uploads into a new file', () => {
    const staged = join(dir, 'staged');
    writeFileSync(staged, 'payload');
    expect(run({ kind: 'upload', local: '/x/payload', remote: join(dir, 'up') }, staged).ok).toBe(true);
    expect(readFileSync(join(dir, 'up'), 'utf-8')).toBe('payload');
  });
});

describe('classifySudoFailure', () => {
  it('passes the action’s own error through once sudo let it in', () => {
    expect(classifySudoFailure(`${SUDO_MARKER}\nrmdir: failed to remove '/x': Directory not empty\n`, 1)).toEqual({
      ok: false,
      reason: 'failed',
      message: "rmdir: failed to remove '/x': Directory not empty"
    });
  });

  it('asks for a password when sudo -n needs one', () => {
    expect(classifySudoFailure('sudo: a password is required\n', 1).reason).toBe('password');
  });

  it('tells a wrong password apart', () => {
    const stderr = 'Sorry, try again.\nsudo: no password was provided\nsudo: 1 incorrect password attempt\n';
    expect(classifySudoFailure(stderr, 1).reason).toBe('badPassword');
  });

  it('knows when the user may not use sudo, or sudo is missing', () => {
    expect(classifySudoFailure('bob is not in the sudoers file.  This incident will be reported.\n', 1).reason).toBe('notAllowed');
    expect(classifySudoFailure('Sorry, user bob is not allowed to execute \'/bin/sh\' as root on web.\n', 1).reason).toBe('notAllowed');
    expect(classifySudoFailure('sh: 1: sudo: not found\n', 127)).toMatchObject({ reason: 'notAllowed', message: 'sudo is not installed on this host.' });
    expect(classifySudoFailure('sudo: sorry, you must have a tty to run sudo\n', 1).reason).toBe('notAllowed');
  });
});

describe('isPermissionDenied', () => {
  it('reads SFTP status 3 and shell messages', () => {
    expect(isPermissionDenied(Object.assign(new Error('Permission denied'), { code: 3 }))).toBe(true);
    expect(isPermissionDenied(new Error("cp: cannot create regular file '/etc/x': Permission denied"))).toBe(true);
    expect(isPermissionDenied(Object.assign(new Error('No such file'), { code: 2 }))).toBe(false);
    expect(isPermissionDenied(undefined)).toBe(false);
  });
});

describe('SudoPasswordCache', () => {
  it('forgets a password after the window without use, and each use extends it', () => {
    let now = 0;
    const cache = new SudoPasswordCache(1000, () => now);
    cache.set('web-1', 'pw');
    now = 900;
    expect(cache.get('web-1')).toBe('pw');
    now = 1800;
    expect(cache.has('web-1')).toBe(true);
    now = 1901;
    expect(cache.has('web-1')).toBe(false);
    expect(cache.get('web-1')).toBeUndefined();
  });

  it('keeps hosts apart and forgets on delete', () => {
    const cache = new SudoPasswordCache();
    cache.set('a', '1');
    cache.set('b', '2');
    cache.delete('a');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe('2');
  });
});

describe('runSudo', () => {
  function shell(result: ExecResult): SudoShell & { calls: { cmd: string; stdin?: string }[] } {
    const calls: { cmd: string; stdin?: string }[] = [];
    return {
      calls,
      async runShell(cmd, _t, _s, stdin) {
        calls.push({ cmd, stdin });
        return result;
      }
    };
  }

  it('sends the password on stdin only, never in the command', async () => {
    const sh = shell({ ok: true, output: '' });
    expect(await runSudo(sh, 'mkdir -- "$1"', ['/srv/x'], 's3cret')).toEqual({ ok: true });
    expect(sh.calls[0].stdin).toBe('s3cret\n');
    expect(sh.calls[0].cmd).not.toContain('s3cret');
  });

  it('tries sudo -n with no stdin when there is no password', async () => {
    const sh = shell({ ok: false, output: '', stderr: 'sudo: a password is required\n', exitCode: 1 });
    expect(await runSudo(sh, 'true', [], undefined)).toMatchObject({ ok: false, reason: 'password' });
    expect(sh.calls[0].stdin).toBeUndefined();
    expect(sh.calls[0].cmd).toContain('sudo -n');
  });

  it('reports a connection failure as failed', async () => {
    const sh = shell({ ok: false, output: '', error: 'channel closed', exitCode: null });
    expect(await runSudo(sh, 'true', [], 'pw')).toEqual({ ok: false, reason: 'failed', message: 'channel closed' });
  });
});

describe('SudoPasswords', () => {
  const host = { name: 'web-1', sudoPasswordRef: undefined as string | undefined };
  const ok = async (): Promise<SudoResult> => ({ ok: true });
  const wrong = async (): Promise<SudoResult> => ({ ok: false, reason: 'badPassword', message: 'Wrong sudo password.' });

  it('remembers a typed password that worked only when asked to', async () => {
    const passwords = new SudoPasswords(new SudoPasswordCache(), async () => 'from-1p');
    await passwords.run(host, 'pw', false, ok);
    expect(passwords.info(host).remembered).toBe(false);
    await passwords.run(host, 'pw', true, ok);
    expect(passwords.info(host).remembered).toBe(true);
    const seen: (string | undefined)[] = [];
    await passwords.run(host, null, false, async (pw) => {
      seen.push(pw);
      return { ok: true };
    });
    expect(seen).toEqual(['pw']);
  });

  it('does not remember a password that was wrong, and forgets a remembered one that is', async () => {
    const passwords = new SudoPasswords(new SudoPasswordCache(), async () => 'x');
    await passwords.run(host, 'bad', true, wrong);
    expect(passwords.info(host).remembered).toBe(false);
    await passwords.run(host, 'good', true, ok);
    await passwords.run(host, null, false, wrong);
    expect(passwords.info(host).remembered).toBe(false);
  });

  it('falls back to the host’s 1Password reference, then to none', async () => {
    const seen: (string | undefined)[] = [];
    const record = async (pw: string | undefined): Promise<SudoResult> => {
      seen.push(pw);
      return { ok: true };
    };
    const passwords = new SudoPasswords(new SudoPasswordCache(), async (ref) => `secret:${ref}`);
    await passwords.run({ name: 'a', sudoPasswordRef: 'op://v/i/p' }, null, false, record);
    await passwords.run({ name: 'b' }, null, false, record);
    expect(seen).toEqual(['secret:op://v/i/p', undefined]);
    expect(passwords.info({ name: 'a', sudoPasswordRef: 'op://v/i/p' }).onePassword).toBe(true);
  });

  it('asks for a password when 1Password cannot be read', async () => {
    const passwords = new SudoPasswords(new SudoPasswordCache(), async () => {
      throw new Error('1Password is locked');
    });
    expect(await passwords.run({ name: 'a', sudoPasswordRef: 'op://v/i/p' }, null, false, ok)).toEqual({
      ok: false,
      reason: 'password',
      message: '1Password: 1Password is locked'
    });
  });
});
