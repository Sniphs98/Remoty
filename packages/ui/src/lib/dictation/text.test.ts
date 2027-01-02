import { describe, expect, it } from 'vitest';
import { TECH_TERMS, dictationTerms, echoesPrompt, formatElapsed, insertDictation, isNoise, resolveLanguage, whisperPrompt } from './text';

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

describe('resolveLanguage', () => {
  it('uses the chosen language, else the system one, else English', () => {
    expect(resolveLanguage('fr', 'de-DE')).toBe('fr');
    expect(resolveLanguage('', 'de-DE')).toBe('de');
    expect(resolveLanguage('', 'pt_BR')).toBe('pt');
    expect(resolveLanguage('', 'xx-YY')).toBe('en');
    expect(resolveLanguage('', undefined)).toBe('en');
  });
});

describe('dictationTerms', () => {
  it('puts the user\'s words first, then the built-in ones, without duplicates', () => {
    const terms = dictationTerms('pve01\nHome Assistant, Zigbee2MQTT;  \n proxmox ', ['Proxmox', 'nginx']);
    expect(terms).toEqual(['pve01', 'Home Assistant', 'Zigbee2MQTT', 'proxmox', 'nginx']);
    expect(dictationTerms('')).toEqual(TECH_TERMS);
  });
});

describe('whisperPrompt', () => {
  it('lists the terms and stops before the limit', () => {
    expect(whisperPrompt(['Proxmox', 'Home Assistant'])).toBe('Proxmox, Home Assistant.');
    expect(whisperPrompt(['aaaa', 'bbbb', 'cccc'], 10)).toBe('aaaa, bbbb.');
    expect(whisperPrompt([])).toBe('');
  });
});

describe('echoesPrompt', () => {
  it('spots a result that only repeats the prompt', () => {
    expect(echoesPrompt('Proxmox, Home Assistant.', 'SSH, Proxmox, Home Assistant, nginx.')).toBe(true);
    expect(echoesPrompt('Proxmox', 'Proxmox, nginx.')).toBe(false);
    expect(echoesPrompt('Kannst du auf Proxmox nachsehen?', 'Proxmox, nginx.')).toBe(false);
  });
});
