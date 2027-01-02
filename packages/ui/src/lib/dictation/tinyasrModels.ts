// Which TinyASR model file to use for a language (models.json on Hugging Face), by the
// rule in tinyasr's INTEGRATION.md: per language code, the entry with the highest
// `version` that the WebAssembly build supports (≤ tinyasr_version()); newer ones are
// ignored. A plain code also matches a variant ("sr" → "sr-Latn").

export type ModelEntry = { languages: string[]; model: string; version: number };

export function chooseModel(entries: ModelEntry[], lang: string, libVersion: number): ModelEntry | null {
  const code = lang.toLowerCase();
  const matches = (l: string): boolean => {
    const c = l.toLowerCase();
    return c === code || c.startsWith(code + '-');
  };
  let best: ModelEntry | null = null;
  for (const e of entries) {
    if (e.version > libVersion || !e.languages.some(matches)) continue;
    if (!best || e.version > best.version) best = e;
  }
  return best;
}
