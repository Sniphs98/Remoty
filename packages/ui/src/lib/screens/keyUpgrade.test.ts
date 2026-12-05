import { describe, expect, it } from 'vitest';
import { keyNeedsUpgrade, keyTypeLabel, upgradeVerdict } from './keyUpgrade';

describe('keyNeedsUpgrade', () => {
  it('flags classical keys, not post-quantum or unknown ones', () => {
    expect(keyNeedsUpgrade('ssh-ed25519')).toBe(true);
    expect(keyNeedsUpgrade('ssh-rsa')).toBe(true);
    expect(keyNeedsUpgrade('ssh-mldsa44-ed25519')).toBe(false);
    expect(keyNeedsUpgrade(null)).toBe(false);
    expect(keyNeedsUpgrade(undefined)).toBe(false);
  });
});

describe('keyTypeLabel', () => {
  it('names the common key types', () => {
    expect(keyTypeLabel('ssh-ed25519')).toBe('Ed25519');
    expect(keyTypeLabel('ecdsa-sha2-nistp384')).toBe('ECDSA NISTP384');
    expect(keyTypeLabel('ssh-mldsa44-ed25519')).toBe('ML-DSA-44 + Ed25519');
  });
});

describe('upgradeVerdict', () => {
  const base = { keyType: 'ssh-ed25519', postQuantum: false, serverVersion: 'OpenSSH_10.6p1' };
  it('offers the upgrade when the server takes post-quantum keys', () => {
    expect(upgradeVerdict({ ...base, serverAccepts: 'yes' })).toEqual({ canUpgrade: true, note: 'OpenSSH_10.6p1 accepts post-quantum keys.' });
  });
  it('explains what an older server needs', () => {
    const v = upgradeVerdict({ ...base, serverAccepts: 'no', serverVersion: 'OpenSSH_9.6p1' });
    expect(v.canUpgrade).toBe(false);
    expect(v.note).toContain('OpenSSH 10.6');
  });
  it('still offers it when unsure, saying the old key stays if it fails', () => {
    const v = upgradeVerdict({ ...base, serverAccepts: 'unknown', serverVersion: null });
    expect(v.canUpgrade).toBe(true);
    expect(v.note).toContain('old key keeps working');
  });
});
