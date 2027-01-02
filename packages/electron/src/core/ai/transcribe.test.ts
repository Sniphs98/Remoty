import { describe, expect, it } from 'vitest';
import { OPENAI_TRANSCRIBE_MODEL, transcribeWithOpenAi } from './transcribe';

describe('transcribeWithOpenAi', () => {
  it('sends the recording with the model, the language and the vocabulary hint', async () => {
    let seen: { url: string; auth: string | null; form: FormData } | undefined;
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      const req = new Request(url, init);
      seen = { url: req.url, auth: req.headers.get('authorization'), form: await req.formData() };
      return new Response(JSON.stringify({ text: ' Prüf mal den Proxmox-Server. ' }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const text = await transcribeWithOpenAi('sk-test', new Uint8Array([1, 2, 3]), 'audio/webm;codecs=opus', 'de', 'nginx on web-1 fails', fake);

    expect(text).toBe('Prüf mal den Proxmox-Server.');
    expect(seen?.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(seen?.auth).toBe('Bearer sk-test');
    expect(seen?.form.get('model')).toBe(OPENAI_TRANSCRIBE_MODEL);
    expect(seen?.form.get('language')).toBe('de');
    expect(String(seen?.form.get('prompt'))).toContain('Proxmox');
    expect(String(seen?.form.get('prompt'))).toContain('nginx on web-1 fails');
    const file = seen?.form.get('file') as File;
    expect(file.name).toBe('dictation.webm');
    expect(file.size).toBe(3);
  });

  it('leaves the language to OpenAI when none is set', async () => {
    let form: FormData | undefined;
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      form = await new Request(url, init).formData();
      return new Response(JSON.stringify({ text: 'hi' }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await transcribeWithOpenAi('sk-test', new Uint8Array([1]), 'audio/ogg', '', '', fake);
    expect(form?.has('language')).toBe(false);
    expect((form?.get('file') as File).name).toBe('dictation.ogg');
  });
});
