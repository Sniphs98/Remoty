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

/** The languages Whisper knows, by ISO 639-1 code. */
const WHISPER_LANGUAGES = new Set(
  ('en de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue').split(' ')
);

/** The language to tell Whisper. Transformers.js does not detect it — without one it
 *  assumes English and translates everything else — so "detect" means the system's
 *  language (`navigator.language`), and English when Whisper does not know that one. */
export function resolveLanguage(setting: string, systemLocale: string | undefined): string {
  if (setting) return setting;
  const code = (systemLocale ?? '').toLowerCase().split(/[-_]/)[0];
  return WHISPER_LANGUAGES.has(code) ? code : 'en';
}

export const DICTATION_LANGUAGES: { value: string; label: string }[] = [
  { value: '', label: 'Same as the system' },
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

export const DICTATION_MODEL_OPTIONS: { value: 'tiny' | 'base' | 'small' | 'turbo'; label: string; description: string }[] = [
  { value: 'tiny', label: 'Fast (Whisper tiny)', description: 'About 40 MB. Quick, but mishears more.' },
  { value: 'base', label: 'Balanced (Whisper base)', description: 'About 80 MB. Fine for English, mishears German more.' },
  { value: 'small', label: 'Accurate (Whisper small)', description: 'About 250 MB. Good for German and technical words.' },
  { value: 'turbo', label: 'Best (Whisper large-v3-turbo)', description: 'About 1.6 GB. Understands best; needs a graphics card to be quick.' }
];
