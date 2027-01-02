// Audio clean-up before Whisper, without the browser's call filters: cut the silence at
// either end (Whisper invents sentences for silence and noise) and bring a quiet
// microphone up to a steady level (the filters' automatic gain is off). Pure functions,
// also used by scripts/dictation-eval.ts so the measurement sees what the app sends.

const RATE = 16_000;
const FRAME = 480; // 30 ms

function frameRms(samples: Float32Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < samples.length; i += FRAME) {
    const end = Math.min(samples.length, i + FRAME);
    let sum = 0;
    for (let j = i; j < end; j++) sum += samples[j] * samples[j];
    out.push(Math.sqrt(sum / Math.max(1, end - i)));
  }
  return out;
}

/** Cuts leading and trailing silence, keeping `padSeconds` around the speech. Speech is
 *  what is clearly louder than the recording's own noise floor (its quietest tenth).
 *  When nothing stands out, the recording is kept as it is: better to let the
 *  recognizer decide than to throw away quiet speech. */
export function trimSilence(samples: Float32Array, padSeconds = 0.3): Float32Array {
  const rms = frameRms(samples);
  if (rms.length < 4) return samples;
  const sorted = [...rms].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const peak = sorted[sorted.length - 1];
  const threshold = Math.max(floor * 3, peak * 0.08, 0.003);
  if (peak < threshold) return samples;
  const first = rms.findIndex((v) => v >= threshold);
  let last = rms.length - 1;
  while (last > first && rms[last] < threshold) last--;
  const pad = Math.round(padSeconds * RATE);
  const start = Math.max(0, first * FRAME - pad);
  const end = Math.min(samples.length, (last + 1) * FRAME + pad);
  return start === 0 && end === samples.length ? samples : samples.slice(start, end);
}

/** Scales the samples so the loudest peak sits at `target`, by at most `maxGain`; never
 *  makes anything quieter. */
export function normalizeLevel(samples: Float32Array, target = 0.7, maxGain = 10): Float32Array {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  if (peak === 0) return samples;
  const gain = Math.min(maxGain, target / peak);
  if (gain <= 1.05) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}

/** What Whisper gets: trimmed, then levelled. */
export function prepareForWhisper(samples: Float32Array): Float32Array {
  return normalizeLevel(trimSilence(samples));
}
