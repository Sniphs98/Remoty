import { describe, expect, it } from 'vitest';
import { kexBadge } from './kexBadge';

describe('kexBadge', () => {
  it('is green for a post-quantum key exchange and names the method', () => {
    const badge = kexBadge({ kex: 'mlkem768x25519-sha256', postQuantum: true, classicalJumps: [] });
    expect(badge.tone).toBe('ok');
    expect(badge.title).toContain('mlkem768x25519-sha256');
    expect(badge.title).not.toContain('Jump');
  });

  it('warns for a classical key exchange and says what the server needs', () => {
    const badge = kexBadge({ kex: 'curve25519-sha256', postQuantum: false, classicalJumps: [] });
    expect(badge.tone).toBe('warn');
    expect(badge.title).toContain('curve25519-sha256');
    expect(badge.title).toContain('OpenSSH 9.9');
  });

  it('mentions jump hosts that are still classical', () => {
    const badge = kexBadge({ kex: 'mlkem768x25519-sha256', postQuantum: true, classicalJumps: ['bastion'] });
    expect(badge.tone).toBe('ok');
    expect(badge.title).toContain('Jump host bastion uses a classical key exchange');
  });

  it('copes with an unknown method', () => {
    expect(kexBadge({ kex: null, postQuantum: false, classicalJumps: [] }).title).toContain('(unknown)');
  });
});
