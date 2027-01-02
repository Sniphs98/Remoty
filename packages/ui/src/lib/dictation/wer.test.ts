import { describe, expect, it } from 'vitest';
import { normalizeWords, wordErrorRate } from './wer';

describe('wordErrorRate', () => {
  it('is zero for the same words, ignoring case and punctuation when normalized', () => {
    expect(wordErrorRate('Kannst du nachsehen?', 'kannst du nachsehen').rate).toBe(0);
    expect(wordErrorRate('Kannst du nachsehen?', 'kannst du nachsehen', false).errors).toBe(2);
  });

  it('counts replaced, missing and extra words', () => {
    // "homeassisten" for "Home Assistant": one replaced, one missing.
    expect(wordErrorRate('meinen Home Assistant Containern', 'meinen homeassisten Containern')).toEqual({ errors: 2, words: 4, rate: 0.5 });
    expect(wordErrorRate('a b c', 'a x b c').errors).toBe(1);
  });

  it('splits hyphenated words like the spoken ones', () => {
    expect(normalizeWords('Proxmox-Server, „RAM“')).toEqual(['proxmox', 'server', 'ram']);
    expect(wordErrorRate('Proxmox-Server', 'Proxmox Server').rate).toBe(0);
  });

  it('handles empty texts', () => {
    expect(wordErrorRate('', '').rate).toBe(0);
    expect(wordErrorRate('', 'hallo').rate).toBe(1);
    expect(wordErrorRate('hallo', '').rate).toBe(1);
  });
});
