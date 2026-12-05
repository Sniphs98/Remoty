import { createPrivateKey, createPublicKey, randomBytes, randomInt } from 'node:crypto';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

/**
 * ML-DSA-44 + Ed25519 composite SSH keys (`ssh-mldsa44-ed25519`, OpenSSH 10.4+, on by
 * default since 10.6), written in OpenSSH's own `openssh-key-v1` format so `ssh`,
 * `ssh-add` and Remoty's patched `ssh2` all read them.
 *
 * Generated here rather than with `ssh-keygen -t mldsa44-ed25519`, which only
 * OpenSSH 10.4+ has; the OpenSSH that ships with Windows and most Linux
 * distributions is older.
 *
 * Layout (draft-miller-sshm-mldsa44-ed25519-composite-sigs, golang.org/x/crypto/ssh):
 *   public key  = ML-DSA-44 public key (1312) || Ed25519 public key (32)
 *   private key = ML-DSA-44 seed (32)         || Ed25519 seed (32)
 */

export const MLDSA44_ED25519 = 'ssh-mldsa44-ed25519';

const ED_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function sshString(data: Buffer | string): Buffer {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
}

function uint32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

/** The composite public key (1344 bytes) belonging to a composite private key (64). */
export function compositePublicKey(privateKey: Buffer): Buffer {
  if (privateKey.length !== 64) throw new Error('invalid ML-DSA-44 + Ed25519 private key');
  const { publicKey } = ml_dsa44.keygen(privateKey.subarray(0, 32));
  const ed = createPrivateKey({ key: Buffer.concat([ED_PKCS8_PREFIX, privateKey.subarray(32)]), format: 'der', type: 'pkcs8' });
  const edPublic = createPublicKey(ed).export({ type: 'spki', format: 'der' }).subarray(-32);
  return Buffer.concat([Buffer.from(publicKey), edPublic]);
}

/** The SSH wire-format public key blob (`string type, string key`). */
export function publicKeyBlob(compositePublic: Buffer): Buffer {
  return Buffer.concat([sshString(MLDSA44_ED25519), sshString(compositePublic)]);
}

export interface GeneratedKey {
  /** The private key file's contents (`-----BEGIN OPENSSH PRIVATE KEY-----`, unencrypted). */
  privateKey: string;
  /** The `.pub` / `authorized_keys` line. */
  publicKey: string;
}

/** Writes `privateKey` (64-byte composite) as an unencrypted OpenSSH private key file. */
export function encodeOpenSshPrivateKey(privateKey: Buffer, comment: string): GeneratedKey {
  const pub = compositePublicKey(privateKey);
  const blob = publicKeyBlob(pub);
  const check = randomInt(0, 2 ** 32);
  let section = Buffer.concat([
    uint32(check),
    uint32(check),
    sshString(MLDSA44_ED25519),
    sshString(pub),
    sshString(privateKey),
    sshString(comment)
  ]);
  // Padded to the cipher block size (8 for "none") with 1, 2, 3, …
  const padLen = (8 - (section.length % 8)) % 8;
  section = Buffer.concat([section, Buffer.from(Array.from({ length: padLen }, (_, i) => i + 1))]);
  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'latin1'),
    sshString('none'),
    sshString('none'),
    sshString(Buffer.alloc(0)),
    uint32(1),
    sshString(blob),
    sshString(section)
  ]);
  const b64 = body.toString('base64').match(/.{1,70}/g)!.join('\n');
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `${MLDSA44_ED25519} ${blob.toString('base64')}${comment ? ` ${comment}` : ''}\n`
  };
}

/** A new random ML-DSA-44 + Ed25519 key pair. */
export function generateMldsaEd25519Key(comment: string): GeneratedKey {
  return encodeOpenSshPrivateKey(randomBytes(64), comment);
}
