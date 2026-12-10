import { describe, expect, it } from 'vitest';
import { autoScrollStep, EDGE_PX, MAX_STEP_PX } from './dragAutoScroll';

describe('autoScrollStep', () => {
  const top = 100;
  const bottom = 900;

  it('does nothing in the middle of the container', () => {
    expect(autoScrollStep(500, top, bottom)).toBe(0);
    expect(autoScrollStep(top + EDGE_PX, top, bottom)).toBe(0);
    expect(autoScrollStep(bottom - EDGE_PX, top, bottom)).toBe(0);
  });

  it('scrolls up near the top and down near the bottom', () => {
    expect(autoScrollStep(top + 10, top, bottom)).toBeLessThan(0);
    expect(autoScrollStep(bottom - 10, top, bottom)).toBeGreaterThan(0);
  });

  it('gets faster closer to the edge and caps beyond it', () => {
    const slow = autoScrollStep(bottom - EDGE_PX + 10, top, bottom);
    const fast = autoScrollStep(bottom - 5, top, bottom);
    expect(fast).toBeGreaterThan(slow);
    expect(autoScrollStep(bottom + 200, top, bottom)).toBe(MAX_STEP_PX);
    expect(autoScrollStep(top - 200, top, bottom)).toBe(-MAX_STEP_PX);
  });

  it('shrinks the edge zone for short containers', () => {
    // 90px tall: zone is 30px, so the middle stays still.
    expect(autoScrollStep(145, 100, 190)).toBe(0);
    expect(autoScrollStep(105, 100, 190)).toBeLessThan(0);
  });
});
