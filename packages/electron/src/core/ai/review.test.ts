import { describe, expect, it } from 'vitest';

import { parseVerdict } from './review';

describe('parseVerdict', () => {
  it('reads a plain JSON answer', () => {
    expect(parseVerdict('{"decision":"allow","reason":"fits"}')).toEqual({ allow: true, reason: 'fits' });
  });

  it('finds the object inside other text', () => {
    expect(parseVerdict('Here: {"decision": "ask", "reason": "deletes data"} done')).toEqual({ allow: false, reason: 'deletes data' });
  });

  it("reads a CLI answer, whose text holds the verdict", () => {
    expect(parseVerdict(JSON.stringify({ text: '{"decision":"allow","reason":"ok"}', commands: [] }).slice(0))).toMatchObject({ allow: true });
  });

  it('asks when the answer is unclear', () => {
    expect(parseVerdict('allow').allow).toBe(false);
    expect(parseVerdict('{"decision":"yes"}').allow).toBe(false);
    expect(parseVerdict('').allow).toBe(false);
  });
});
