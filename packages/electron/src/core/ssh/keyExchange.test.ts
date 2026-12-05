import { describe, expect, it } from 'vitest';
import { Client, Server, utils } from 'ssh2';
import type { AddressInfo } from 'node:net';

import { acceptsMldsaKeys, connectionSecurity, isPostQuantumKex, kexOf, recordKex } from './keyExchange.js';

describe('isPostQuantumKex', () => {
  it('recognises the hybrid post-quantum methods', () => {
    expect(isPostQuantumKex('mlkem768x25519-sha256')).toBe(true);
    expect(isPostQuantumKex('sntrup761x25519-sha512')).toBe(true);
    expect(isPostQuantumKex('sntrup761x25519-sha512@openssh.com')).toBe(true);
  });

  it('does not count classical methods, or an unknown one', () => {
    expect(isPostQuantumKex('curve25519-sha256')).toBe(false);
    expect(isPostQuantumKex('ecdh-sha2-nistp384')).toBe(false);
    expect(isPostQuantumKex('diffie-hellman-group16-sha512')).toBe(false);
    expect(isPostQuantumKex(undefined)).toBe(false);
  });
});

describe('connectionSecurity', () => {
  it('reports the target’s method and the jump hosts that are not post-quantum', () => {
    const target = new Client();
    const pqJump = new Client();
    const oldJump = new Client();
    recordKex(target, 'mlkem768x25519-sha256');
    recordKex(pqJump, 'mlkem768x25519-sha256');
    recordKex(oldJump, 'curve25519-sha256');
    expect(
      connectionSecurity(target, [
        { name: 'bastion-a', client: pqJump },
        { name: 'bastion-b', client: oldJump }
      ])
    ).toEqual({ kex: 'mlkem768x25519-sha256', postQuantum: true, classicalJumps: ['bastion-b'] });
  });

  it('is not post-quantum while the handshake has not been recorded', () => {
    const target = new Client();
    expect(kexOf(target)).toBeUndefined();
    expect(connectionSecurity(target, [])).toEqual({ kex: undefined, postQuantum: false, classicalJumps: [] });
  });
});

/** Connects a real `ssh2` client to a real `ssh2` server on loopback and returns the
 *  key exchange the client negotiated. `serverKex` limits what the server offers. */
async function negotiate(serverKex?: string[]): Promise<string> {
  const hostKey = utils.generateKeyPairSync('ed25519').private;
  const server = new Server({ hostKeys: [hostKey], ...(serverKex ? { algorithms: { kex: serverKex } } : {}) }, (conn) => {
    conn.on('authentication', (ctx) => ctx.accept());
    conn.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await new Promise<string>((resolve, reject) => {
      const client = new Client();
      let kex = '';
      client.on('handshake', (negotiated) => (kex = negotiated.kex));
      client.on('ready', () => {
        client.end();
        resolve(kex);
      });
      client.on('error', reject);
      client.connect({ host: '127.0.0.1', port, username: 'u', password: 'p', hostVerifier: () => true });
    });
  } finally {
    server.close();
  }
}

// The ML-KEM-768 + X25519 key exchange comes from patches/ssh2+1.17.0.patch: these
// fail if that patch wasn't applied (`npm install` runs patch-package).
describe('ssh2 with the post-quantum patch', () => {
  it('negotiates mlkem768x25519-sha256 first when both sides offer it', async () => {
    expect(await negotiate()).toBe('mlkem768x25519-sha256');
  });

  it('falls back to curve25519 when the server does not offer it', async () => {
    expect(await negotiate(['curve25519-sha256'])).toBe('curve25519-sha256');
  });
});

describe('acceptsMldsaKeys', () => {
  it('trusts server-sig-algs when it lists the key type', () => {
    expect(acceptsMldsaKeys({ version: 'OpenSSH_10.4', signatureAlgorithms: ['ssh-ed25519', 'ssh-mldsa44-ed25519'] })).toBe('yes');
  });

  it('knows OpenSSH before 10.4 has no such keys', () => {
    expect(acceptsMldsaKeys({ version: 'OpenSSH_9.6p1', signatureAlgorithms: undefined })).toBe('no');
    expect(acceptsMldsaKeys({ version: 'OpenSSH_10.2', signatureAlgorithms: ['ssh-ed25519'] })).toBe('no');
  });

  it('takes OpenSSH 10.6 and later as yes (on by default)', () => {
    expect(acceptsMldsaKeys({ version: 'OpenSSH_10.6p2', signatureAlgorithms: undefined })).toBe('yes');
    expect(acceptsMldsaKeys({ version: 'OpenSSH_11.0', signatureAlgorithms: undefined })).toBe('yes');
  });

  it('is unsure for OpenSSH 10.4/10.5 that do not list them, and for unknown servers', () => {
    expect(acceptsMldsaKeys({ version: 'OpenSSH_10.5', signatureAlgorithms: ['ssh-ed25519'] })).toBe('unknown');
    expect(acceptsMldsaKeys({ version: 'dropbear_2025.88', signatureAlgorithms: undefined })).toBe('unknown');
    expect(acceptsMldsaKeys({ version: 'dropbear_2025.88', signatureAlgorithms: ['ssh-ed25519'] })).toBe('no');
  });
});
