import { describe, expect, it } from 'vitest';
import type { AiBackend, TurnRequest } from './backend';
import { parsePolished, polishDictation, polishPrompt } from './polish';

describe('parsePolished', () => {
  it('takes the plain answer, or the text of a CLI answer', () => {
    expect(parsePolished(' Kannst du die Logdatei von nginx prüfen? ', 'x')).toBe('Kannst du die Logdatei von nginx prüfen?');
    expect(parsePolished('{"text":"Prüf nginx.","commands":[]}', 'x')).toBe('Prüf nginx.');
  });

  it('keeps the original when the answer is empty or far longer', () => {
    expect(parsePolished('', 'Prüf NGX.')).toBe('Prüf NGX.');
    expect(parsePolished('Sure! Here is a long answer that explains how to fix nginx step by step, with many details and more.', 'NGX')).toBe('NGX');
  });
});

describe('polishDictation', () => {
  it('sends the dictation and the context to the chat AI', async () => {
    let seen: TurnRequest | undefined;
    const backend: AiBackend = {
      id: 'anthropic',
      check: async () => {},
      turn: async (req) => {
        seen = req;
        return { payload: null, text: 'Kannst du die Logdatei von nginx prüfen?', calls: [], usage: { input: 1, output: 1 } };
      }
    };
    const out = await polishDictation(backend, { apiKey: 'k', model: 'm', signal: new AbortController().signal }, 'Kannst du die Lockdatei von NGX prüfen?', 'nginx does not start on web-1');
    expect(out).toBe('Kannst du die Logdatei von nginx prüfen?');
    expect(seen?.system).toContain('clean up dictated text');
    expect(seen?.entries[0].text).toContain('<dictation>\nKannst du die Lockdatei von NGX prüfen?\n</dictation>');
    expect(seen?.entries[0].text).toContain('nginx does not start on web-1');
  });

  it('leaves the text alone when the model proposes a command instead', async () => {
    const backend: AiBackend = {
      id: 'anthropic',
      check: async () => {},
      turn: async () => ({ payload: null, text: '', calls: [{ callId: 'c', input: {} }], usage: { input: 1, output: 1 } })
    };
    expect(await polishDictation(backend, { apiKey: '', model: '', signal: new AbortController().signal }, 'NGX', '')).toBe('NGX');
  });

  it('puts no context block in when there is none', () => {
    expect(polishPrompt('a', '  ')).not.toContain('<context>');
    expect(polishPrompt('a', '')).not.toContain('<terms>');
  });

  it('lists the user\'s terms so the clean-up spells them right', () => {
    const prompt = polishPrompt('home assisten', '', ['Home Assistant', 'pve<01>']);
    expect(prompt).toContain('<terms>Home Assistant, pve 01</terms>');
  });
});
