import OpenAI, { toFile } from 'openai';

/**
 * Dictation through OpenAI's speech-to-text (Settings → AI → Dictation → OpenAI): the
 * recording the AI panel made goes to `/v1/audio/transcriptions` with the user's OpenAI
 * API key, and the text comes back. The local Whisper in the renderer is the other way.
 */

export const OPENAI_TRANSCRIBE_MODEL = 'gpt-4o-transcribe';

/** Words a terminal user says that a speech model otherwise spells as ordinary words
 *  ("Engine X", "Cube Control"); the model takes them as a hint, not as text. */
export const DICTATION_PROMPT =
  'A request to an AI helper about a server, spoken in a terminal app. Terms: SSH, Linux, Proxmox, LXC, VM, Home Assistant, ' +
  'Docker, Compose, Kubernetes, kubectl, nginx, Apache, systemd, systemctl, journalctl, sudo, apt, RAM, CPU, ZFS, NFS, DNS, ' +
  'IP, Port, Cron, Bash, zsh, Git, PostgreSQL, MySQL, Redis.';

/** At most 25 MB per request (OpenAI's limit): about half an hour of Opus audio. */
const MAX_BYTES = 25 * 1024 * 1024;

function extension(mimeType: string): string {
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'm4a';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
}

export async function transcribeWithOpenAi(
  apiKey: string,
  audio: Uint8Array,
  mimeType: string,
  language: string,
  /** What the chat is about: names in it help the model spell them. */
  context = '',
  /** Tests: stands in for the network. */
  fetchImpl?: typeof fetch
): Promise<string> {
  if (audio.byteLength > MAX_BYTES) throw new Error('the recording is too long for OpenAI (25 MB at most)');
  const client = new OpenAI({ apiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const file = await toFile(audio, `dictation.${extension(mimeType)}`, { type: mimeType || 'audio/webm' });
  const out = await client.audio.transcriptions.create({
    file,
    model: OPENAI_TRANSCRIBE_MODEL,
    ...(language ? { language } : {}),
    prompt: context.trim() ? `${DICTATION_PROMPT} Conversation so far: ${context.trim().slice(-800)}` : DICTATION_PROMPT,
    response_format: 'json'
  });
  return out.text.trim();
}
