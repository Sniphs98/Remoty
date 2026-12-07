import type { Client } from 'ssh2';

/**
 * Which key exchange a connection negotiated, and whether that protects it against
 * "harvest now, decrypt later" (a recording of today's traffic decrypted once a
 * quantum computer can break X25519/ECDH).
 *
 * Remoty offers `mlkem768x25519-sha256` (ML-KEM-768 + X25519, hybrid) first — added
 * to `ssh2` by `patches/ssh2+1.17.0.patch` — so a connection that ends up with
 * anything else is one whose server doesn't offer it (OpenSSH before 9.9, or
 * another server that hasn't added it yet).
 */

/** Hybrid post-quantum key exchange methods. Remoty itself can only negotiate
 *  `mlkem768x25519-sha256`; the others are listed so the check stays right if
 *  the library learns them. */
const POST_QUANTUM_KEX = new Set([
  'mlkem768x25519-sha256',
  'mlkem768nistp256-sha256',
  'mlkem1024nistp384-sha384',
  'sntrup761x25519-sha512',
  'sntrup761x25519-sha512@openssh.com'
]);

/** Whether `kex` is a (hybrid) post-quantum key exchange method. */
export function isPostQuantumKex(kex: string | undefined): boolean {
  return kex !== undefined && POST_QUANTUM_KEX.has(kex);
}

/** The key exchange each live client negotiated, as `ssh2`'s `handshake` event
 *  reported it (again after a re-key). */
const negotiatedKex = new WeakMap<Client, string>();

/** Records the key exchange `client` negotiated. */
export function recordKex(client: Client, kex: string): void {
  negotiatedKex.set(client, kex);
}

/** The key exchange `client` negotiated, once its handshake is done. */
export function kexOf(client: Client): string | undefined {
  return negotiatedKex.get(client);
}

/** What a terminal tab shows about its connection's key exchange. */
export interface ConnectionSecurity {
  /** The method negotiated with the host itself (undefined: not known). */
  kex: string | undefined;
  /** The host's own key exchange is post-quantum. With a ProxyJump this is the
   *  one that matters for the session's content: it is end-to-end to the host,
   *  carried inside the bastion connections. */
  postQuantum: boolean;
  /** Jump hosts on the way (by name) whose key exchange is not post-quantum.
   *  Empty for a direct connection. */
  classicalJumps: string[];
}

/** The security summary for a connection to `target` through `jumps` (named). */
export function connectionSecurity(target: Client, jumps: { name: string; client: Client }[]): ConnectionSecurity {
  const kex = kexOf(target);
  return {
    kex,
    postQuantum: isPostQuantumKex(kex),
    classicalJumps: jumps.filter((j) => !isPostQuantumKex(kexOf(j.client))).map((j) => j.name)
  };
}

/** What an SSH server said about itself during the handshake. */
export interface ServerInfo {
  /** Its software version, e.g. `OpenSSH_10.6p1` (undefined: not known). */
  version: string | undefined;
  /** The public key algorithms it accepts for sign-in (`server-sig-algs`,
   *  RFC 8308). Undefined when it didn't say, as older servers don't. */
  signatureAlgorithms: string[] | undefined;
}

const serverInfo = new WeakMap<Client, ServerInfo>();

/** Records what `client`'s server announced, once it is signed in. Reads two
 *  values `ssh2` keeps: `_remoteVer` (its own) and `serverSigAlgs` (set by
 *  patches/ssh2+1.17.0.patch). */
export function recordServerInfo(client: Client): void {
  const c = client as unknown as { _remoteVer?: unknown; serverSigAlgs?: unknown };
  serverInfo.set(client, {
    version: typeof c._remoteVer === 'string' ? c._remoteVer : undefined,
    signatureAlgorithms: Array.isArray(c.serverSigAlgs) ? c.serverSigAlgs.filter((a): a is string => typeof a === 'string') : undefined
  });
}

export function serverInfoOf(client: Client): ServerInfo {
  return serverInfo.get(client) ?? { version: undefined, signatureAlgorithms: undefined };
}

/** The OpenSSH version in a server's software version (`OpenSSH_10.6p1` → [10, 6]). */
export function openSshVersion(version: string | undefined): [number, number] | undefined {
  const m = /^OpenSSH_(\d+)\.(\d+)/.exec(version ?? '');
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

/** Whether a server takes `ssh-mldsa44-ed25519` keys for sign-in: `yes` when it lists
 *  them in `server-sig-algs` or is OpenSSH 10.6+ (on by default there); `no` for an
 *  OpenSSH older than 10.4 (no such keys), or another server whose list leaves them
 *  out; `unknown` otherwise (OpenSSH 10.4/10.5 have them only when turned on). A
 *  wrong `yes` costs nothing: the key upgrade proves the new key works before it
 *  removes the old one. */
export function acceptsMldsaKeys(info: ServerInfo): 'yes' | 'no' | 'unknown' {
  if (info.signatureAlgorithms?.includes('ssh-mldsa44-ed25519')) return 'yes';
  const v = openSshVersion(info.version);
  if (v !== undefined) {
    if (v[0] < 10 || (v[0] === 10 && v[1] < 4)) return 'no';
    if (v[0] > 10 || v[1] >= 6) return 'yes';
    return 'unknown';
  }
  return info.signatureAlgorithms !== undefined ? 'no' : 'unknown';
}
