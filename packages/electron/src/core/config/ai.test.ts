import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTATION, dictationFrom } from './ai';

describe('dictationFrom', () => {
  it('falls back to the defaults for missing or unknown values', () => {
    expect(dictationFrom(undefined)).toEqual(DEFAULT_DICTATION);
    expect(dictationFrom({ engine: 'google', model: 'huge', language: 'Deutsch' })).toEqual(DEFAULT_DICTATION);
  });

  it('keeps a known model and a language code', () => {
    expect(dictationFrom({ engine: 'openai', model: 'small', language: 'de' })).toEqual({ engine: 'openai', model: 'small', language: 'de' });
    expect(dictationFrom({ model: 'tiny', language: '' })).toEqual({ engine: 'local', model: 'tiny', language: '' });
    expect(dictationFrom({ engine: 'tinyasr', model: 'turbo' })).toEqual({ engine: 'tinyasr', model: 'turbo', language: '' });
  });

  it('fills what an update leaves out from the current settings', () => {
    expect(dictationFrom({ language: 'en' }, { engine: 'openai', model: 'small', language: 'de' })).toEqual({ engine: 'openai', model: 'small', language: 'en' });
  });
});
