import { describe, expect, it } from 'vitest';

import { mayRunAlone, nextToRunAlone } from './aiApproval';

const cmd = (id: string, approval?: 'readOnly' | 'reviewed' | 'checking' | 'ask', state: 'proposed' | 'ran' = 'proposed') =>
  ({ id, state, approval, risk: 'safe' as const });

describe('mayRunAlone', () => {
  it('follows the current mode, not the one the command was marked under', () => {
    expect(mayRunAlone(cmd('a', 'readOnly'), 'readOnly')).toBe(true);
    expect(mayRunAlone(cmd('a', 'readOnly'), 'off')).toBe(false);
    expect(mayRunAlone(cmd('a', 'reviewed'), 'auto')).toBe(true);
    expect(mayRunAlone(cmd('a', 'reviewed'), 'readOnly')).toBe(false);
    expect(mayRunAlone(cmd('a', 'checking'), 'auto')).toBe(false);
    expect(mayRunAlone(cmd('a', 'ask'), 'auto')).toBe(false);
    expect(mayRunAlone(cmd('a'), 'auto')).toBe(false);
  });

  it('never runs a dangerous command alone', () => {
    expect(mayRunAlone({ ...cmd('a', 'reviewed'), risk: 'danger' }, 'auto')).toBe(false);
  });
});

describe('nextToRunAlone', () => {
  const live = new Set(['a', 'b', 'c']);
  it('takes the first waiting card, and stops at one that needs a click', () => {
    expect(nextToRunAlone([cmd('a', 'readOnly', 'ran'), cmd('b', 'readOnly'), cmd('c', 'readOnly')], 'readOnly', live)?.id).toBe('b');
    expect(nextToRunAlone([cmd('a', 'ask'), cmd('b', 'readOnly')], 'readOnly', live)).toBeUndefined();
    expect(nextToRunAlone([cmd('a', 'checking'), cmd('b', 'readOnly')], 'auto', live)).toBeUndefined();
  });

  it('leaves cards from an earlier session alone', () => {
    expect(nextToRunAlone([cmd('x', 'readOnly')], 'readOnly', live)).toBeUndefined();
  });
});
