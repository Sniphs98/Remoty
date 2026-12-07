import { readFile } from 'node:fs/promises';
import { utils } from 'ssh2';

import type { Host } from './client.js';
import { acceptsMldsaKeys } from './keyExchange.js';
import { buildAuthorizedKeysCommand, generateKeyPair, isInstallableKeyLine } from './keySetup.js';
import { MLDSA44_ED25519 } from './pqKey.js';
import { connectBudgetMs, expandTilde, SshSession } from './session.js';

/**
 * Upgrading a host's SSH key to post-quantum ML-DSA-44 + Ed25519
 * (`ssh-mldsa44-ed25519`, OpenSSH 10.6+).
 *
 * Safety, in the spirit of keySetup.ts:
 * - The old key keeps working until the new one is proven to sign in on its own.
 * - authorized_keys is backed up before the old key's line is taken out, and put
 *   back from that backup if the new key then fails.
 * - Only the old key's own line goes (matched by its exact base64 blob); every
 *   other line stays. The old key file on this computer is never touched.
 */

const STEP_TIMEOUT_MS = 15_000;

export type KeyUpgradeStep = 'generateKey' | 'copyPublicKey' | 'verifyKeyAuth' | 'removeOldKey' | 'finalCheck';

export const UPGRADE_STEPS: KeyUpgradeStep[] = ['generateKey', 'copyPublicKey', 'verifyKeyAuth', 'removeOldKey', 'finalCheck'];

const UPGRADE_STEP_DESCRIPTIONS: Record<KeyUpgradeStep, string> = {
  generateKey: 'Generating ML-DSA-44 + Ed25519 key pair',
  copyPublicKey: 'Copying new public key to server',
  verifyKeyAuth: 'Verifying the new key on its own',
  removeOldKey: 'Removing the old key from the server',
  finalCheck: 'Final verification'
};

export function upgradeStepDescription(step: KeyUpgradeStep): string {
  return UPGRADE_STEP_DESCRIPTIONS[step];
}

export function upgradeStepIndex(step: KeyUpgradeStep): number {
  return UPGRADE_STEPS.indexOf(step) + 1;
}

/** The key a host signs in with, as far as this computer knows. */
export interface CurrentKey {
  /** e.g. `ssh-ed25519`; undefined when the host has no key file or it can't be read. */
  type: string | undefined;
  /** The public key blob (base64, as in authorized_keys), when known. */
  blobBase64: string | undefined;
}

/** Reads the type and public blob of `identityFile`: from its `.pub` next to it,
 *  else from the private key itself (unencrypted only). */
export async function readCurrentKey(identityFile: string | undefined): Promise<CurrentKey> {
  if (identityFile === undefined) return { type: undefined, blobBase64: undefined };
  const path = expandTilde(identityFile);
  try {
    const [type, blob] = (await readFile(`${path}.pub`, 'utf-8')).trim().split(/\s+/);
    if (type && blob) return { type, blobBase64: blob };
  } catch {
    // no .pub — fall back to the private key
  }
  try {
    const parsed = utils.parseKey(await readFile(path));
    const key = Array.isArray(parsed) ? parsed[0] : parsed;
    if (key && !(key instanceof Error)) return { type: key.type, blobBase64: key.getPublicSSH().toString('base64') };
  } catch {
    // unreadable
  }
  return { type: undefined, blobBase64: undefined };
}

/** What the dashboard shows about a host's key: is it post-quantum, and can the
 *  server take a post-quantum one. */
export interface KeyUpgradeCheck {
  keyType: string | undefined;
  postQuantum: boolean;
  /** Whether the server takes ML-DSA-44 + Ed25519 keys (see `acceptsMldsaKeys`). */
  serverAccepts: 'yes' | 'no' | 'unknown';
  /** The server's software version, e.g. `OpenSSH_10.6p1`. */
  serverVersion: string | undefined;
}

/** Checks `host`'s key and what its server takes, over `session` (already signed in). */
export async function checkKeyUpgrade(host: Host, session: SshSession): Promise<KeyUpgradeCheck> {
  const current = await readCurrentKey(host.identityFile);
  const info = session.serverInfo();
  return {
    keyType: current.type,
    postQuantum: current.type === MLDSA44_ED25519,
    serverAccepts: acceptsMldsaKeys(info),
    serverVersion: info.version
  };
}

/** A base64 SSH key blob is only ever `[A-Za-z0-9+/=]`; anything else is refused
 *  before it reaches a shell command. */
function assertBase64(blob: string): void {
  if (!/^[A-Za-z0-9+/]+=*$/.test(blob)) throw new Error('Key blob is not base64');
}

/** Builds the command that takes `oldBlob`'s line out of authorized_keys, after a
 *  timestamped backup, and only if `newBlob`'s line is there (so the new key can't
 *  be locked out with the old). Rewrites the file in place with `cat >` so its
 *  owner, mode and SELinux label stay. Prints `REMOTY_NEW_KEY_MISSING` and changes
 *  nothing if the new key isn't there; prints the backup's path otherwise. */
export function buildRemoveOldKeyCommand(oldBlob: string, newBlob: string, timestamp: string): string {
  assertBase64(oldBlob);
  assertBase64(newBlob);
  if (!/^[0-9_]+$/.test(timestamp)) throw new Error('bad timestamp');
  const backup = `~/.ssh/authorized_keys.remoty_backup.${timestamp}`;
  return (
    `grep -qF -- '${newBlob}' ~/.ssh/authorized_keys || { echo REMOTY_NEW_KEY_MISSING; exit 1; }; ` +
    `cp -p ~/.ssh/authorized_keys ${backup} && ` +
    `grep -vF -- '${oldBlob}' ${backup} > ~/.ssh/authorized_keys.remoty_tmp; ` +
    `cat ~/.ssh/authorized_keys.remoty_tmp > ~/.ssh/authorized_keys && rm -f ~/.ssh/authorized_keys.remoty_tmp && ` +
    `echo "REMOTY_BACKUP ${backup}"`
  );
}

/** Builds the command that puts the authorized_keys backup `backup` back. */
export function buildRestoreAuthorizedKeysCommand(timestamp: string): string {
  if (!/^[0-9_]+$/.test(timestamp)) throw new Error('bad timestamp');
  return `cat ~/.ssh/authorized_keys.remoty_backup.${timestamp} > ~/.ssh/authorized_keys`;
}

function utcTimestamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

export interface KeyUpgradeResult {
  keyPath: string;
  /** The old key's line was taken out of the server's authorized_keys. */
  oldKeyRemoved: boolean;
}

/**
 * Replaces `host`'s key with a new ML-DSA-44 + Ed25519 one. `session` is signed in
 * the usual way (with the old key) and stays open throughout, so a failure can
 * always be repaired over it. With `removeOldKey` false, the old key stays
 * authorised next to the new one.
 */
export async function upgradeKeyForHost(
  host: Host,
  session: SshSession,
  removeOldKey: boolean,
  onProgress?: (step: KeyUpgradeStep) => void
): Promise<KeyUpgradeResult> {
  const verifyTimeoutMs = Math.max(STEP_TIMEOUT_MS, await connectBudgetMs(host));
  const old = await readCurrentKey(host.identityFile);
  if (old.type === MLDSA44_ED25519) throw new Error('This host already uses a post-quantum key.');

  // 1. Generate.
  onProgress?.('generateKey');
  const { privateKeyPath, publicKeyPath } = await generateKeyPair(host.name, 'mldsa44-ed25519');
  const publicLine = (await readFile(publicKeyPath, 'utf-8')).trim();
  if (!isInstallableKeyLine(publicLine) || /[\r\n\0]/.test(publicLine)) throw new Error('Generated public key is malformed');
  const newBlob = publicLine.split(/\s+/)[1];
  const privateKey = await readFile(privateKeyPath);

  // 2. Install next to the old key.
  onProgress?.('copyPublicKey');
  try {
    await withTimeout(session.runCommandChecked(buildAuthorizedKeysCommand(publicLine)), STEP_TIMEOUT_MS, 'Copying the key');
  } catch (e) {
    throw new Error(`Failed to copy the new key to the server: ${(e as Error).message}. Nothing else changed.`);
  }

  // 3. Prove it signs in on its own.
  onProgress?.('verifyKeyAuth');
  try {
    const test = await withTimeout(SshSession.connectWithOnlyKey(host, privateKey), verifyTimeoutMs, 'Signing in with the new key');
    test.disconnect();
  } catch (e) {
    throw new Error(
      `The server did not accept the new post-quantum key (${(e as Error).message}). ` +
        'It needs OpenSSH 10.6 or newer, or ssh-mldsa44-ed25519 in PubkeyAcceptedAlgorithms. Your old key still works.'
    );
  }

  if (!removeOldKey || old.blobBase64 === undefined) {
    return { keyPath: privateKeyPath, oldKeyRemoved: false };
  }

  // 4. Take the old key's line out, after a backup.
  onProgress?.('removeOldKey');
  const timestamp = utcTimestamp();
  let output: string;
  try {
    output = await withTimeout(session.runCommand(buildRemoveOldKeyCommand(old.blobBase64, newBlob, timestamp)), STEP_TIMEOUT_MS, 'Removing the old key');
  } catch (e) {
    throw new Error(`Could not remove the old key: ${(e as Error).message}. Both keys work; the new one is saved.`);
  }
  if (!output.includes('REMOTY_BACKUP')) {
    throw new Error('Could not remove the old key from authorized_keys. Both keys work; the new one is saved.');
  }

  // 5. The new key still signs in with the old one gone; if not, put the backup back.
  onProgress?.('finalCheck');
  try {
    const final = await withTimeout(SshSession.connectWithOnlyKey(host, privateKey), verifyTimeoutMs, 'Final check');
    final.disconnect();
  } catch (e) {
    await withTimeout(session.runCommandChecked(buildRestoreAuthorizedKeysCommand(timestamp)), STEP_TIMEOUT_MS, 'Restoring authorized_keys').catch(() => {});
    throw new Error(`Final check failed (${(e as Error).message}); authorized_keys was restored from its backup, so the old key works again.`);
  }

  return { keyPath: privateKeyPath, oldKeyRemoved: true };
}
