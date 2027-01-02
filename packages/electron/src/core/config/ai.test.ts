import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTATION, MAX_VOCABULARY, dictationFrom } from './ai';

const rest = { polish: true, vocabulary: '', voiceFilters: false };

describe('dictationFrom', () => {
  it('falls back to the defaults for missing or unknown values', () => {
    expect(dictationFrom(undefined)).toEqual(DEFAULT_DICTATION);
    expect(dictationFrom({ engine: 'google', model: 'huge', language: 'Deutsch', vocabulary: 3, voiceFilters: 'yes' })).toEqual(DEFAULT_DICTATION);
    expect(DEFAULT_DICTATION.model).toBe('auto');
    expect(DEFAULT_DICTATION.voiceFilters).toBe(false);
  });

  it('keeps a known model and a language code', () => {
    expect(dictationFrom({ engine: 'openai', model: 'small', language: 'de', polish: true })).toEqual({ engine: 'openai', model: 'small', language: 'de', ...rest });
    expect(dictationFrom({ model: 'tiny', language: '' })).toEqual({ engine: 'local', model: 'tiny', language: '', ...rest });
    expect(dictationFrom({ engine: 'tinyasr', model: 'turbo' })).toEqual({ engine: 'tinyasr', model: 'turbo', language: '', ...rest });
    expect(dictationFrom({ model: 'turbo-de' }).model).toBe('turbo-de');
  });

  it('keeps the vocabulary, cut to its limit, and the filter switch', () => {
    expect(dictationFrom({ vocabulary: 'Proxmox\nHome Assistant', voiceFilters: true })).toMatchObject({ vocabulary: 'Proxmox\nHome Assistant', voiceFilters: true });
    expect(dictationFrom({ vocabulary: 'x'.repeat(MAX_VOCABULARY + 50) }).vocabulary).toHaveLength(MAX_VOCABULARY);
  });

  it('fills what an update leaves out from the current settings', () => {
    const current = { engine: 'openai', model: 'small', language: 'de', polish: true, vocabulary: 'pve01', voiceFilters: true } as const;
    expect(dictationFrom({ language: 'en', polish: false }, current)).toEqual({ ...current, language: 'en', polish: false });
  });
});
