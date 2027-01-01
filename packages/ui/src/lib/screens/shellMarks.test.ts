import { describe, expect, it } from 'vitest';
import { ShellMarkScanner } from './shellMarks';

const enc = (s: string) => new TextEncoder().encode(s);

describe('ShellMarkScanner', () => {
  it('finds marks ended by BEL or ESC \\, with where they end', () => {
    const data = 'x\x1b]133;A\x07$ \x1b]133;D;1\x1b\\y';
    const marks = new ShellMarkScanner().scan(enc(data));
    expect(marks.map((m) => m.payload)).toEqual(['A', 'D;1']);
    expect(data.slice(0, marks[0].end)).toBe('x\x1b]133;A\x07');
    expect(data.slice(marks[1].end)).toBe('y');
  });

  it('follows a mark split across chunks', () => {
    const scanner = new ShellMarkScanner();
    expect(scanner.scan(enc('out\x1b]13'))).toEqual([]);
    expect(scanner.scan(enc('3;C'))).toEqual([]);
    expect(scanner.scan(enc('\x1b'))).toEqual([]);
    expect(scanner.scan(enc('\\rest'))).toEqual([{ end: 1, payload: 'C' }]);
  });

  it('ignores other OSC sequences', () => {
    expect(new ShellMarkScanner().scan('\x1b]0;title\x07\x1b]1337;x\x07')).toEqual([]);
  });
});
