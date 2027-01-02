import { describe, expect, it } from 'vitest';
import { normalizeLevel, prepareForWhisper, trimSilence } from './audio';

const RATE = 16_000;

/** `seconds` of a tone at `amp` (speech stand-in), or of faint noise. */
function tone(seconds: number, amp: number): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / RATE));
}
function noise(seconds: number, amp: number): Float32Array {
  let x = 1;
  return Float32Array.from({ length: Math.round(seconds * RATE) }, () => {
    x = (x * 16807) % 2147483647;
    return amp * ((x / 2147483647) * 2 - 1);
  });
}
function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('trimSilence', () => {
  it('cuts the quiet ends and keeps a little padding around the speech', () => {
    const rec = join(noise(2, 0.002), tone(1, 0.2), noise(3, 0.002));
    const out = trimSilence(rec, 0.3);
    expect(out.length / RATE).toBeGreaterThan(1.5);
    expect(out.length / RATE).toBeLessThan(1.75);
  });

  it('keeps a recording in which nothing stands out', () => {
    const rec = noise(2, 0.001);
    expect(trimSilence(rec)).toBe(rec);
  });

  it('keeps speech that fills the whole recording', () => {
    const rec = tone(2, 0.3);
    expect(trimSilence(rec)).toBe(rec);
  });
});

describe('normalizeLevel', () => {
  it('brings a quiet recording up, at most tenfold', () => {
    const out = normalizeLevel(tone(0.5, 0.1));
    expect(Math.max(...out)).toBeCloseTo(0.7, 2);
    expect(Math.max(...normalizeLevel(tone(0.5, 0.01)))).toBeCloseTo(0.1, 2);
  });

  it('leaves a loud recording and silence alone', () => {
    const loud = tone(0.5, 0.9);
    expect(normalizeLevel(loud)).toBe(loud);
    const zero = new Float32Array(100);
    expect(normalizeLevel(zero)).toBe(zero);
  });
});

describe('prepareForWhisper', () => {
  it('trims and levels', () => {
    const out = prepareForWhisper(join(noise(2, 0.001), tone(1, 0.05), noise(2, 0.001)));
    expect(out.length / RATE).toBeLessThan(1.8);
    expect(Math.max(...out)).toBeCloseTo(0.5, 2); // tenfold at most
  });
});
