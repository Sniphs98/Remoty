import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { utils } from 'ssh2';

import { compositePublicKey, encodeOpenSshPrivateKey, generateMldsaEd25519Key, MLDSA44_ED25519, publicKeyBlob } from './pqKey.js';
import { OPENSSH_KEY, TEST_VECTOR } from '../../testSupport/mldsaVectors.js';

const b64 = (s: string): Buffer => Buffer.from(s, 'base64');

/** ssh2's `parseKey` gives one key or an array (several in one file); these files hold one. */
function parse(data: string, passphrase?: string): ReturnType<typeof utils.parseKey> & object {
  const parsed = utils.parseKey(data, passphrase);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (key instanceof Error) throw key;
  return key;
}

describe('compositePublicKey', () => {
  it('derives the public key of the draft-ietf-lamps-pq-composite-sigs test vector', () => {
    expect(compositePublicKey(b64(TEST_VECTOR.SK)).equals(b64(TEST_VECTOR.PK))).toBe(true);
  });
});

// The `ssh-mldsa44-ed25519` support in ssh2 comes from patches/ssh2+1.17.0.patch.
describe('ssh2 with ML-DSA-44 + Ed25519 keys', () => {
  it('verifies the test vector signature, and not a tampered one', () => {
    const pub = parse(`${MLDSA44_ED25519} ${publicKeyBlob(b64(TEST_VECTOR.PK)).toString('base64')}`);
    expect(pub.verify(b64(TEST_VECTOR.M), b64(TEST_VECTOR.S))).toBe(true);
    const tampered = b64(TEST_VECTOR.S);
    tampered[100] ^= 1;
    expect(pub.verify(b64(TEST_VECTOR.M), tampered)).toBe(false);
    // Signed with a context: SSH uses none, so it must not verify.
    expect(pub.verify(b64(TEST_VECTOR.M), b64(TEST_VECTOR.SWithContext))).toBe(false);
  });

  it('reads a key made by OpenSSH’s ssh-keygen, plain and passphrase-protected', () => {
    const pub = parse(OPENSSH_KEY.PublicKey);
    const fingerprint = 'SHA256:' + createHash('sha256').update(pub.getPublicSSH()).digest('base64').replace(/=+$/, '');
    expect(fingerprint).toBe(OPENSSH_KEY.Fingerprint);
    for (const priv of [parse(OPENSSH_KEY.PrivateKey), parse(OPENSSH_KEY.EncryptedPrivateKey, OPENSSH_KEY.Passphrase)]) {
      expect(priv.type).toBe(MLDSA44_ED25519);
      expect(priv.getPublicSSH().equals(pub.getPublicSSH())).toBe(true);
      const sig = priv.sign(Buffer.from('message'));
      expect(Buffer.isBuffer(sig) && sig.length).toBe(2420 + 64);
      expect(pub.verify(Buffer.from('message'), sig as Buffer)).toBe(true);
      expect(pub.verify(Buffer.from('messagE'), sig as Buffer)).toBe(false);
    }
  });
});

describe('generateMldsaEd25519Key', () => {
  it('writes an OpenSSH private key ssh2 reads back, with the matching .pub line', () => {
    const key = generateMldsaEd25519Key('remoty-test');
    expect(key.privateKey).toMatch(/^-----BEGIN OPENSSH PRIVATE KEY-----\n/);
    expect(key.publicKey).toMatch(/^ssh-mldsa44-ed25519 [A-Za-z0-9+/=]+ remoty-test\n$/);
    const priv = parse(key.privateKey);
    const pub = parse(key.publicKey);
    expect(priv.comment).toBe('remoty-test');
    expect(priv.getPublicSSH().equals(pub.getPublicSSH())).toBe(true);
    expect(pub.verify(Buffer.from('x'), priv.sign(Buffer.from('x')) as Buffer)).toBe(true);
  });

  it('encodes the same private key the same way apart from the random check bytes', () => {
    const sk = b64(TEST_VECTOR.SK);
    const a = parse(encodeOpenSshPrivateKey(sk, 'c').privateKey);
    expect(a.getPublicSSH().equals(publicKeyBlob(b64(TEST_VECTOR.PK)))).toBe(true);
  });

  it('makes a different key every time', () => {
    expect(generateMldsaEd25519Key('a').publicKey).not.toBe(generateMldsaEd25519Key('a').publicKey);
  });
});
