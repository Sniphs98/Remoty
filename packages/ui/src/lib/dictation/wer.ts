// Word error rate: how many words the recognizer got wrong (replaced, left out or added)
// per word that was said. Used by scripts/dictation-eval.ts to compare models and
// settings on the user's own recordings. `normalized` ignores case and punctuation, as
// benchmarks do; the raw rate also counts "Proxmox-Server" vs "Proxmox Server".

export type WerResult = { errors: number; words: number; rate: number };

export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[„“”"'’‚‘«».,;:!?()[\]{}…–—]/g, ' ')
    .replace(/-/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function rawWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** Edit distance between two word lists (Levenshtein over words). */
export function wordEdits(ref: string[], hyp: string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const row = [i];
    for (let j = 1; j <= hyp.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[hyp.length];
}

export function wordErrorRate(reference: string, hypothesis: string, normalized = true): WerResult {
  const split = normalized ? normalizeWords : rawWords;
  const ref = split(reference);
  const hyp = split(hypothesis);
  const errors = wordEdits(ref, hyp);
  return { errors, words: ref.length, rate: ref.length ? errors / ref.length : hyp.length ? 1 : 0 };
}
