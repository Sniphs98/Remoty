import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTATION, dictationFrom } from './ai';

describe('dictationFrom', () => {
  it('falls back to the defaults for missing or unknown values', () => {
    expect(dictationFrom(undefined)).toEqual(DEFAULT_DICTATION);
    expect(dictationFrom({ model: 'huge', language: 'Deutsch' })).toEqual(DEFAULT_DICTATION);
  });

  it('keeps a known model and a language code', () => {
    expect(dictationFrom({ model: 'small', language: 'de' })).toEqual({ model: 'small', language: 'de' });
    expect(dictationFrom({ model: 'tiny', language: '' })).toEqual({ model: 'tiny', language: '' });
  });

  it('fills what an update leaves out from the current settings', () => {
    expect(dictationFrom({ language: 'en' }, { model: 'small', language: 'de' })).toEqual({ model: 'small', language: 'en' });
  });
});
