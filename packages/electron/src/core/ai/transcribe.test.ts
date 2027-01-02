import { describe, expect, it } from 'vitest';
import { OPENAI_TRANSCRIBE_MODEL, cleanKeywords, transcribeWithOpenAi } from './transcribe';

function fakeApi(seen: { url?: string; auth?: string | null; form?: FormData }, text = ' Prüf mal den Proxmox-Server. '): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const req = new Request(url, init);
    seen.url = req.url;
    seen.auth = req.headers.get('authorization');
    seen.form = await req.formData();
    return new Response(JSON.stringify({ text }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

describe('transcribeWithOpenAi', () => {
  it('sends the recording with gpt-transcribe, the language, the keywords and the context', async () => {
    const seen: { url?: string; auth?: string | null; form?: FormData } = {};
    const text = await transcribeWithOpenAi('sk-test', new Uint8Array([1, 2, 3]), 'audio/webm;codecs=opus', 'de', 'nginx on web-1 fails', ['Proxmox', 'Home Assistant'], fakeApi(seen));

    expect(text).toBe('Prüf mal den Proxmox-Server.');
    expect(OPENAI_TRANSCRIBE_MODEL).toBe('gpt-transcribe');
    expect(seen.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(seen.auth).toBe('Bearer sk-test');
    expect(seen.form?.get('model')).toBe('gpt-transcribe');
    expect(seen.form?.getAll('languages[]')).toEqual(['de']);
    expect(seen.form?.has('language')).toBe(false);
    expect(seen.form?.getAll('keywords[]')).toEqual(['Proxmox', 'Home Assistant']);
    expect(seen.form?.get('prompt')).toBe('nginx on web-1 fails');
    const file = seen.form?.get('file') as File;
    expect(file.name).toBe('dictation.webm');
    expect(file.size).toBe(3);
  });

  it('leaves language, keywords and prompt out when there are none', async () => {
    const seen: { form?: FormData } = {};
    await transcribeWithOpenAi('sk-test', new Uint8Array([1]), 'audio/ogg', '', '', [], fakeApi(seen, 'hi'));
    expect(seen.form?.has('languages[]')).toBe(false);
    expect(seen.form?.has('keywords[]')).toBe(false);
    expect(seen.form?.has('prompt')).toBe(false);
    expect((seen.form?.get('file') as File).name).toBe('dictation.ogg');
  });
});

describe('cleanKeywords', () => {
  it('drops what OpenAI refuses, duplicates and non-strings', () => {
    expect(cleanKeywords(['nginx', 'NGINX', ' a<b>\nc ', '', 3, 'Proxmox'])).toEqual(['nginx', 'a b c', 'Proxmox']);
    expect(cleanKeywords('nginx')).toEqual([]);
    expect(cleanKeywords(Array.from({ length: 150 }, (_, i) => `w${i}`))).toHaveLength(100);
  });
});
