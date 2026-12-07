import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Server, utils } from 'ssh2';

import { defaultHost, type Host } from './client.js';
import { buildRemoveOldKeyCommand, readCurrentKey, upgradeKeyForHost } from './keyUpgrade.js';
import { SshSession } from './session.js';

describe('buildRemoveOldKeyCommand', () => {
  it('refuses a key blob that is not base64, before it reaches a shell', () => {
    expect(() => buildRemoveOldKeyCommand("AAAA'; rm -rf ~; '", 'AAAA', '20261205_120000')).toThrow();
    expect(() => buildRemoveOldKeyCommand('AAAA', 'AAAA$(id)', '20261205_120000')).toThrow();
  });
});

// The whole upgrade against an in-process SSH server whose authorized_keys and shell
// are real: a temporary HOME stands in for both the server account and this
// computer's ~/.ssh. POSIX shells only.
describe.skipIf(process.platform === 'win32')('upgradeKeyForHost', () => {
  let home: string;
  let savedHome: string | undefined;
  let savedAgent: string | undefined;
  let server: Server;
  let host: Host;
  /** Key types the server takes for sign-in (all, unless a test narrows it). */
  let acceptedTypes: string[] | undefined;

  const authorizedKeys = (): string => join(home, '.ssh', 'authorized_keys');

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'remoty-upgrade-'));
    savedHome = process.env.HOME;
    savedAgent = process.env.SSH_AUTH_SOCK;
    process.env.HOME = home; // os.homedir(): where keys and known_hosts go
    delete process.env.SSH_AUTH_SOCK; // no agent standing in for the keys
    await mkdir(join(home, '.ssh'), { recursive: true });
    acceptedTypes = undefined;

    // The host's current key: an Ed25519 one, authorised on the server.
    const old = utils.generateKeyPairSync('ed25519', { comment: 'old-key' });
    await writeFile(join(home, '.ssh', 'old_ed25519'), old.private, { mode: 0o600 });
    await writeFile(join(home, '.ssh', 'old_ed25519.pub'), `${old.public}\n`);
    await writeFile(authorizedKeys(), `# a comment\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOtherKeyOfSomeoneElse0000000000000000000 other\n${old.public}\n`);

    server = new Server({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, (conn) => {
      conn.on('error', () => {});
      conn.on('authentication', async (ctx) => {
        if (ctx.method !== 'publickey') return ctx.reject(['publickey']);
        if (acceptedTypes && !acceptedTypes.includes(ctx.key.algo)) return ctx.reject(['publickey']);
        const lines = (await readFile(authorizedKeys(), 'utf-8')).split('\n');
        const listed = lines.some((l) => l.split(/\s+/)[1] === ctx.key.data.toString('base64'));
        if (!listed) return ctx.reject(['publickey']);
        if (!ctx.signature) return ctx.accept();
        const key = utils.parseKey(ctx.key.data);
        const parsed = Array.isArray(key) ? key[0] : key;
        if (parsed instanceof Error) return ctx.reject(['publickey']);
        return parsed.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) === true ? ctx.accept() : ctx.reject(['publickey']);
      });
      conn.on('ready', () => {
        conn.on('session', (accept) => {
          accept().on('exec', (acceptExec, _reject, info) => {
            const channel = acceptExec();
            const shell = spawn('bash', ['-c', info.command], { env: { HOME: home, PATH: process.env.PATH } });
            shell.stdout.pipe(channel, { end: false });
            shell.stderr.pipe(channel.stderr, { end: false });
            shell.on('close', (code) => {
              channel.exit(code ?? 1);
              channel.end();
            });
          });
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    host = {
      ...defaultHost(),
      name: 'pq-test',
      hostname: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      user: 'tester',
      identityFile: join(home, '.ssh', 'old_ed25519'),
      source: 'manual'
    };
  });

  afterEach(async () => {
    server.close();
    process.env.HOME = savedHome;
    if (savedAgent !== undefined) process.env.SSH_AUTH_SOCK = savedAgent;
    await rm(home, { recursive: true, force: true });
  });

  async function signsInWith(path: string): Promise<boolean> {
    try {
      (await SshSession.connectWithOnlyKey(host, await readFile(path))).disconnect();
      return true;
    } catch {
      return false;
    }
  }

  it('installs a post-quantum key, proves it, and takes out only the old key’s line', async () => {
    const session = await SshSession.connect(host);
    const steps: string[] = [];
    let result;
    try {
      result = await upgradeKeyForHost(host, session, true, (s) => steps.push(s));
    } finally {
      session.disconnect();
    }

    expect(steps).toEqual(['generateKey', 'copyPublicKey', 'verifyKeyAuth', 'removeOldKey', 'finalCheck']);
    expect(result.oldKeyRemoved).toBe(true);
    expect(result.keyPath).toBe(join(home, '.ssh', 'remoty_pq-test_mldsa44_ed25519'));
    expect((await readCurrentKey(result.keyPath)).type).toBe('ssh-mldsa44-ed25519');

    const lines = (await readFile(authorizedKeys(), 'utf-8')).trim().split('\n');
    expect(lines[0]).toBe('# a comment');
    expect(lines[1]).toMatch(/ other$/); // someone else's key stays
    expect(lines.some((l) => l.startsWith('ssh-mldsa44-ed25519 '))).toBe(true);
    expect(lines.some((l) => l.endsWith(' old-key'))).toBe(false);
    expect((await readdir(join(home, '.ssh'))).some((f) => f.startsWith('authorized_keys.remoty_backup.'))).toBe(true);

    expect(await signsInWith(result.keyPath)).toBe(true);
    expect(await signsInWith(join(home, '.ssh', 'old_ed25519'))).toBe(false);
  });

  it('keeps the old key when asked to', async () => {
    const session = await SshSession.connect(host);
    try {
      const result = await upgradeKeyForHost(host, session, false);
      expect(result.oldKeyRemoved).toBe(false);
      expect(await signsInWith(result.keyPath)).toBe(true);
    } finally {
      session.disconnect();
    }
    expect(await signsInWith(join(home, '.ssh', 'old_ed25519'))).toBe(true);
  });

  it('leaves the old key working when the server turns the new key down', async () => {
    acceptedTypes = ['ssh-ed25519'];
    const session = await SshSession.connect(host);
    try {
      await expect(upgradeKeyForHost(host, session, true)).rejects.toThrow(/did not accept the new post-quantum key/);
    } finally {
      session.disconnect();
    }
    expect(await readFile(authorizedKeys(), 'utf-8')).toContain('old-key');
    expect(await signsInWith(join(home, '.ssh', 'old_ed25519'))).toBe(true);
  });

  it('refuses a host that already has a post-quantum key', async () => {
    const session = await SshSession.connect(host);
    try {
      const { keyPath } = await upgradeKeyForHost(host, session, false);
      await expect(upgradeKeyForHost({ ...host, identityFile: keyPath }, session, true)).rejects.toThrow(/already uses a post-quantum key/);
    } finally {
      session.disconnect();
    }
  });
});
