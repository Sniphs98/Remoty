// The microphone test in Settings → AI: a few seconds of the user speaking, judged the
// way speech recognition hears it. Levels are in dBFS (0 = the loudest a sample can be).
// Pure, so the thresholds are tested without a microphone.

const FRAME = 480; // 30 ms at 16 kHz

export type MicVerdict = 'silent' | 'clipping' | 'quiet' | 'noisy' | 'loud' | 'good';

export type MicCheck = {
  verdict: MicVerdict;
  /** How loud the speech is: the 95th percentile of 30 ms frames (the loud ones, so
   *  a short sentence in a longer recording still counts). */
  speechDb: number;
  /** The background between words: the 10th percentile. */
  noiseDb: number;
  /** Speech over background, in dB. */
  snrDb: number;
  peakDb: number;
  /** Share of samples at full scale. */
  clipped: number;
};

const db = (v: number): number => (v > 0 ? 20 * Math.log10(v) : -120);

export function analyzeMic(samples: Float32Array): MicCheck {
  const frames: number[] = [];
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i += FRAME) {
    const end = Math.min(samples.length, i + FRAME);
    let sum = 0;
    for (let j = i; j < end; j++) {
      const a = Math.abs(samples[j]);
      sum += a * a;
      if (a > peak) peak = a;
      if (a >= 0.99) clipped++;
    }
    frames.push(Math.sqrt(sum / Math.max(1, end - i)));
  }
  frames.sort((a, b) => a - b);
  const at = (q: number): number => frames[Math.min(frames.length - 1, Math.floor(frames.length * q))] ?? 0;
  const speechDb = db(at(0.95));
  const noiseDb = db(at(0.1));
  const result = { speechDb, noiseDb, snrDb: speechDb - noiseDb, peakDb: db(peak), clipped: samples.length ? clipped / samples.length : 0 };
  return { verdict: verdictOf(result), ...result };
}

function verdictOf(m: Omit<MicCheck, 'verdict'>): MicVerdict {
  if (m.peakDb < -50) return 'silent';
  if (m.clipped > 0.001) return 'clipping';
  if (m.speechDb < -38) return 'quiet';
  if (m.snrDb < 15) return 'noisy';
  if (m.speechDb > -6) return 'loud';
  return 'good';
}

/** What the verdict means and what to do, for the settings. */
export const MIC_ADVICE: Record<MicVerdict, { title: string; tip: string; ok: boolean }> = {
  silent: {
    title: 'Nothing to hear',
    tip: 'The microphone sends silence. Check that the right one is chosen in your system settings and that it is not muted.',
    ok: false
  },
  clipping: {
    title: 'Too loud — the sound distorts',
    tip: 'Turn the input level down in your system sound settings, or move the microphone a little further away.',
    ok: false
  },
  quiet: {
    title: 'Very quiet',
    tip: 'Move closer to the microphone or turn its input level up in your system sound settings. A headset microphone works best.',
    ok: false
  },
  noisy: {
    title: 'Lots of background noise',
    tip: 'Your voice barely stands out from the noise (fan, room, hum). Speak closer to the microphone, find a quieter spot, or turn on the call filters below.',
    ok: false
  },
  loud: {
    title: 'Loud, but fine',
    tip: 'Close to distorting. If words get cut off, turn the input level down a little.',
    ok: true
  },
  good: {
    title: 'Sounds good',
    tip: 'Loud and clear enough for speech recognition.',
    ok: true
  }
};
