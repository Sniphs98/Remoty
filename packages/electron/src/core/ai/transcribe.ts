import OpenAI, { toFile } from 'openai';

/**
 * Dictation through OpenAI's speech-to-text (Settings → AI → Dictation → OpenAI): the
 * recording the AI panel made goes to `/v1/audio/transcriptions` with the user's OpenAI
 * API key, and the text comes back. The local Whisper in the renderer is the other way.
 *
 * `gpt-transcribe` replaces `gpt-4o-transcribe`, which OpenAI shuts down on 26 Feb 2027.
 * It takes the words to expect as `keywords` (names, commands, the user's vocabulary)
 * and what the conversation is about as `prompt`, which should be in the spoken language
 * — so no fixed English hint any more.
 */

export const OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe';

/** At most 25 MB per request (OpenAI's limit): about half an hour of Opus audio. */
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_KEYWORDS = 100;
const MAX_PROMPT = 800;

function extension(mimeType: string): string {
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'm4a';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
}

/** Keywords as OpenAI takes them: one line each, no `<`, `>` or line breaks, no
 *  duplicates, a sane number. */
export function cleanKeywords(keywords: unknown): string[] {
  if (!Array.isArray(keywords)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keywords) {
    if (typeof k !== 'string') continue;
    const word = k.replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

export async function transcribeWithOpenAi(
  apiKey: string,
  audio: Uint8Array,
  mimeType: string,
  language: string,
  /** What the chat is about: names in it help the model spell them. */
  context = '',
  /** Words to expect: technical terms and the user's vocabulary. */
  keywords: string[] = [],
  /** Tests: stands in for the network. */
  fetchImpl?: typeof fetch
): Promise<string> {
  if (audio.byteLength > MAX_BYTES) throw new Error('the recording is too long for OpenAI (25 MB at most)');
  const client = new OpenAI({ apiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const file = await toFile(audio, `dictation.${extension(mimeType)}`, { type: mimeType || 'audio/webm' });
  const words = cleanKeywords(keywords);
  const prompt = context.trim().slice(-MAX_PROMPT);
  const out = await client.audio.transcriptions.create({
    file,
    model: OPENAI_TRANSCRIBE_MODEL,
    // gpt-transcribe takes `languages` in place of `language`.
    ...(language ? { languages: [language] } : {}),
    ...(words.length ? { keywords: words } : {}),
    ...(prompt ? { prompt } : {})
  });
  return out.text.trim();
}
