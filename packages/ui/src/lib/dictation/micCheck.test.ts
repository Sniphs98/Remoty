import { describe, expect, it } from 'vitest';
import { analyzeMic } from './micCheck';

const RATE = 16_000;
function speechWithNoise(speechAmp: number, noiseAmp: number, seconds = 3): Float32Array {
  let x = 7;
  const out = new Float32Array(seconds * RATE);
  for (let i = 0; i < out.length; i++) {
    x = (x * 16807) % 2147483647;
    const noise = noiseAmp * ((x / 2147483647) * 2 - 1);
    // Speech in the middle second only, like a short phrase between pauses.
    const speaking = i > RATE && i < 2 * RATE;
    out[i] = noise + (speaking ? speechAmp * Math.sin((2 * Math.PI * 200 * i) / RATE) : 0);
  }
  return out;
}

describe('analyzeMic', () => {
  it('calls clear speech over a quiet room good', () => {
    const m = analyzeMic(speechWithNoise(0.2, 0.002));
    expect(m.verdict).toBe('good');
    expect(m.snrDb).toBeGreaterThan(30);
  });

  it('finds silence, clipping, quiet speech and noise', () => {
    expect(analyzeMic(new Float32Array(RATE)).verdict).toBe('silent');
    expect(analyzeMic(speechWithNoise(1.5, 0.002).map((v) => Math.max(-1, Math.min(1, v)))).verdict).toBe('clipping');
    expect(analyzeMic(speechWithNoise(0.01, 0.0005)).verdict).toBe('quiet');
    expect(analyzeMic(speechWithNoise(0.1, 0.05)).verdict).toBe('noisy');
    expect(analyzeMic(speechWithNoise(0.8, 0.002)).verdict).toBe('loud');
  });
});
