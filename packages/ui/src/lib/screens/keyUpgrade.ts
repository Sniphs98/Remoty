import type { KeyUpgradeCheckDto } from '$lib/bindings';

/** The post-quantum SSH key type (ML-DSA-44 + Ed25519, OpenSSH 10.6+). */
export const PQ_KEY_TYPE = 'ssh-mldsa44-ed25519';

/** Whether a host's key (its type, as `host_key_types` reports it) is worth upgrading:
 *  a key Remoty can read that isn't post-quantum yet. */
export function keyNeedsUpgrade(keyType: string | null | undefined): boolean {
  return typeof keyType === 'string' && keyType !== PQ_KEY_TYPE;
}

/** A readable name for an SSH key type. */
export function keyTypeLabel(keyType: string | null | undefined): string {
  switch (keyType) {
    case 'ssh-ed25519':
      return 'Ed25519';
    case 'ssh-rsa':
      return 'RSA';
    case PQ_KEY_TYPE:
      return 'ML-DSA-44 + Ed25519';
    case undefined:
    case null:
      return 'unknown';
    default:
      return keyType.startsWith('ecdsa-sha2-') ? `ECDSA ${keyType.slice('ecdsa-sha2-'.length).toUpperCase()}` : keyType;
  }
}

/** What the upgrade dialog says about the server, and whether it offers the upgrade. */
export function upgradeVerdict(check: KeyUpgradeCheckDto): { canUpgrade: boolean; note: string } {
  const server = check.serverVersion ?? 'This server';
  if (check.postQuantum) return { canUpgrade: false, note: 'This host already uses a post-quantum key.' };
  if (check.serverAccepts === 'yes') return { canUpgrade: true, note: `${server} accepts post-quantum keys.` };
  if (check.serverAccepts === 'no') {
    return { canUpgrade: false, note: `${server} does not accept post-quantum keys. That needs OpenSSH 10.6 or newer on the server.` };
  }
  return {
    canUpgrade: true,
    note: `Couldn't tell whether ${server} accepts post-quantum keys (it needs OpenSSH 10.6, or 10.4 with them turned on). If it doesn't, the upgrade stops and your old key keeps working.`
  };
}
