import { describe, expect, it } from 'vitest';
import { formatElapsed, insertDictation, isNoise, resolveLanguage, toMono } from './text';

describe('insertDictation', () => {
  it('fills an empty box', () => {
    expect(insertDictation('', 0, 0, ' Hallo Welt ')).toEqual({ value: 'Hallo Welt', caret: 10 });
  });

  it('adds a space after existing text', () => {
    expect(insertDictation('nginx startet nicht.', 20, 20, 'Was kann ich tun?')).toEqual({
      value: 'nginx startet nicht. Was kann ich tun?',
      caret: 38
    });
  });

  it('replaces the selection and keeps spaces around it', () => {
    const r = insertDictation('check the XXX logs', 10, 13, 'nginx');
    expect(r.value).toBe('check the nginx logs');
    expect(r.caret).toBe(15);
  });

  it('puts a space before following words but not before punctuation', () => {
    expect(insertDictation('foo', 0, 0, 'bar').value).toBe('bar foo');
    expect(insertDictation('.', 0, 0, 'bar').value).toBe('bar.');
  });

  it('leaves the box alone when nothing was heard', () => {
    expect(insertDictation('abc', 1, 2, '   ')).toEqual({ value: 'abc', caret: 2 });
  });
});

describe('isNoise', () => {
  it("knows Whisper's silence markers", () => {
    expect(isNoise('[BLANK_AUDIO]')).toBe(true);
    expect(isNoise(' (Musik) ')).toBe(true);
    expect(isNoise('...')).toBe(true);
    expect(isNoise('')).toBe(true);
    expect(isNoise('Starte nginx neu.')).toBe(false);
  });
});

describe('formatElapsed', () => {
  it('shows minutes and seconds', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65_400)).toBe('1:05');
  });
});

describe('toMono', () => {
  it('averages channels into a copy', () => {
    const a = new Float32Array([1, 0]);
    expect(Array.from(toMono([a, new Float32Array([0, 1])]))).toEqual([0.5, 0.5]);
    const one = toMono([a]);
    expect(one).not.toBe(a);
    expect(Array.from(one)).toEqual([1, 0]);
  });
});

describe('resolveLanguage', () => {
  it('uses the chosen language, else the system one, else English', () => {
    expect(resolveLanguage('fr', 'de-DE')).toBe('fr');
    expect(resolveLanguage('', 'de-DE')).toBe('de');
    expect(resolveLanguage('', 'pt_BR')).toBe('pt');
    expect(resolveLanguage('', 'xx-YY')).toBe('en');
    expect(resolveLanguage('', undefined)).toBe('en');
  });
});
