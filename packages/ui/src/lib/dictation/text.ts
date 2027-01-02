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

export const DICTATION_MODEL_OPTIONS: { value: 'auto' | 'tiny' | 'base' | 'small' | 'turbo' | 'turbo-de'; label: string; description: string }[] = [
  { value: 'auto', label: 'Automatic', description: 'Best (large-v3-turbo) where the graphics card runs it quickly, else Accurate (small).' },
  { value: 'tiny', label: 'Fast (Whisper tiny)', description: 'About 40 MB. Quick, but mishears more.' },
  { value: 'base', label: 'Balanced (Whisper base)', description: 'About 80 MB. Fine for English, mishears German more.' },
  { value: 'small', label: 'Accurate (Whisper small)', description: 'About 250 MB. Good for German and technical words.' },
  { value: 'turbo', label: 'Best (Whisper large-v3-turbo)', description: 'About 1.6 GB. Understands best; needs a graphics card to be quick.' },
  { value: 'turbo-de', label: 'Best for German (large-v3-turbo, German)', description: 'About 1.6 GB. large-v3-turbo trained further on German speech; for German only.' }
];

/** Words a terminal user says that recognizers otherwise spell as ordinary words
 *  ("Engine X", "Cube Control"): a hint for every recognizer, after the user's own. */
export const TECH_TERMS = [
  'SSH', 'Linux', 'Proxmox', 'LXC', 'VM', 'Home Assistant', 'Docker', 'Compose', 'Kubernetes', 'kubectl', 'nginx', 'Apache',
  'systemd', 'systemctl', 'journalctl', 'sudo', 'apt', 'RAM', 'CPU', 'ZFS', 'NFS', 'DNS', 'IP', 'Cron', 'Bash', 'zsh', 'Git',
  'PostgreSQL', 'MySQL', 'Redis'
];

/** The user's vocabulary (one per line, or separated by commas or semicolons), then the
 *  built-in terms, without duplicates. */
export function dictationTerms(vocabulary: string | undefined, builtIn: string[] = TECH_TERMS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(vocabulary ?? '').split(/[\n,;]+/), ...builtIn]) {
    const term = raw.replace(/\s+/g, ' ').trim();
    if (!term || term.length > 60 || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push(term);
  }
  return out;
}

/** Whisper's prompt ("previous text"): the words to expect, as a plain list. Whisper
 *  copies their spelling; it reads at most ~220 tokens, so the list is cut. */
export function whisperPrompt(terms: string[], maxChars = 600): string {
  let out = '';
  for (const t of terms) {
    const next = out ? `${out}, ${t}` : t;
    if (next.length > maxChars) break;
    out = next;
  }
  return out ? `${out}.` : '';
}

/** Whisper, prompted and given silence, sometimes just repeats the prompt: such a
 *  result counts as nothing heard. */
export function echoesPrompt(text: string, prompt: string): boolean {
  const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const t = norm(text);
  return t.split(' ').length >= 3 && norm(prompt).includes(t);
}
