import { describe, expect, it } from 'vitest';
import { chooseModel, type ModelEntry } from './tinyasrModels';

const E: ModelEntry[] = [
  { languages: ['silero-vad'], model: 'vad', version: 10 },
  { languages: ['fr', 'de'], model: 'fr-de-10', version: 10 },
  { languages: ['de'], model: 'de-12', version: 12 },
  { languages: ['sr-Cyrl', 'sr-Latn'], model: 'sr', version: 10 }
];

describe('chooseModel', () => {
  it('takes the newest entry the library supports', () => {
    expect(chooseModel(E, 'de', 10)?.model).toBe('fr-de-10');
    expect(chooseModel(E, 'de', 12)?.model).toBe('de-12');
    expect(chooseModel(E, 'DE', 11)?.model).toBe('fr-de-10');
  });

  it('matches a variant by its plain code, and finds the helper models', () => {
    expect(chooseModel(E, 'sr', 10)?.model).toBe('sr');
    expect(chooseModel(E, 'silero-vad', 10)?.model).toBe('vad');
  });

  it('has nothing for an unknown language or a too-old library', () => {
    expect(chooseModel(E, 'xx', 10)).toBeNull();
    expect(chooseModel(E, 'fr', 9)).toBeNull();
  });
});
