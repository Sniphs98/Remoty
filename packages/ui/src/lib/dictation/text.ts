// Pure helpers for dictation: where the recognized words go in the message box, and the
// languages offered in Settings → AI.

/** Puts `spoken` in place of the selection `[start, end)` of `draft`, with a space on
 *  either side where the neighbouring text needs one. Returns the new text and where the
 *  caret goes (after the inserted words). */
export function insertDictation(draft: string, start: number, end: number, spoken: string): { value: string; caret: number } {
  const words = spoken.replace(/\s+/g, ' ').trim();
  if (!words) return { value: draft, caret: end };
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '';
  const value = before + lead + words + trail + after;
  return { value, caret: before.length + lead.length + words.length };
}

/** Whisper's filler for silence or noise, which should not end up in the message. */
export function isNoise(text: string): boolean {
  const t = text.trim();
  return !t || /^[[(][^\])]*[\])]$/.test(t) || /^[.…\s]+$/.test(t);
}

/** `m:ss` for the recording timer. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Averages the channels of an `AudioBuffer`-like object into one. */
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array();
  if (channels.length === 1) return new Float32Array(channels[0]);
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  return out;
}

export const DICTATION_LANGUAGES: { value: string; label: string }[] = [
  { value: '', label: 'Detect automatically' },
  { value: 'de', label: 'German' },
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'French' },
  { value: 'es', label: 'Spanish' },
  { value: 'it', label: 'Italian' },
  { value: 'nl', label: 'Dutch' },
  { value: 'pl', label: 'Polish' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'tr', label: 'Turkish' },
  { value: 'uk', label: 'Ukrainian' },
  { value: 'ru', label: 'Russian' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ja', label: 'Japanese' }
];

export const DICTATION_MODEL_OPTIONS: { value: 'tiny' | 'base' | 'small'; label: string; description: string }[] = [
  { value: 'tiny', label: 'Fast (Whisper tiny)', description: 'About 40 MB. Quick, but mishears more.' },
  { value: 'base', label: 'Balanced (Whisper base)', description: 'About 80 MB. Good for most dictation.' },
  { value: 'small', label: 'Accurate (Whisper small)', description: 'About 250 MB. Best for German and accents; slower.' }
];
