import type { ConnectionSecurityDto } from '$lib/bindings';

/** What an SSH tab's key-exchange badge shows: whether the connection is protected
 *  against "harvest now, decrypt later", and the tooltip that explains it. */
export interface KexBadge {
  tone: 'ok' | 'warn';
  /** Short text for screen readers. */
  label: string;
  /** The hover text: which method was negotiated and what that means. */
  title: string;
}

export function kexBadge(security: ConnectionSecurityDto): KexBadge {
  const method = security.kex ?? 'unknown';
  const jumps =
    security.classicalJumps.length === 0
      ? ''
      : `\nJump ${security.classicalJumps.length === 1 ? 'host' : 'hosts'} ${security.classicalJumps.join(', ')} ` +
        `${security.classicalJumps.length === 1 ? 'uses' : 'use'} a classical key exchange; ` +
        'the session itself is still protected end to end.';
  if (security.postQuantum) {
    return {
      tone: 'ok',
      label: 'Post-quantum key exchange',
      title:
        `Post-quantum key exchange (${method}).\n` +
        'Recorded traffic of this session cannot be decrypted later with a quantum computer.' +
        jumps
    };
  }
  return {
    tone: 'warn',
    label: 'Classical key exchange',
    title:
      `Classical key exchange (${method}): not protected against "harvest now, decrypt later".\n` +
      'This server does not offer ML-KEM-768 + X25519. It needs OpenSSH 9.9 or newer ' +
      '(10.0 and later use it by default).' +
      jumps
  };
}
