import { describe, expect, it } from 'vitest';
import { BlockTracker, commandAfterPrompt, type BlockTerminal } from './terminalBlocks';

/** A screen without scrollback limits: `lines` are absolute rows, the cursor is on the last. */
function fakeTerminal(rows = 24) {
  const lines: string[] = [''];
  const term: BlockTerminal & { print(text: string): void; type(text: string): void } = {
    rows,
    buffer: {
      active: {
        type: 'normal',
        get baseY() {
          return Math.max(0, lines.length - rows);
        },
        get cursorY() {
          return lines.length - 1 - Math.max(0, lines.length - rows);
        },
        getLine: (y) => (y < lines.length ? { isWrapped: false, translateToString: () => lines[y].trimEnd() } : undefined)
      }
    },
    registerMarker(offset = 0) {
      const line = lines.length - 1 + offset;
      let disposed = false;
      return { line, get isDisposed() { return disposed; }, dispose: () => (disposed = true) };
    },
    /** Output: text, then a newline per `\n`. */
    print(text: string) {
      const parts = text.split('\n');
      lines[lines.length - 1] += parts[0];
      for (const p of parts.slice(1)) lines.push(p);
    },
    type(text: string) {
      lines[lines.length - 1] += text;
    }
  };
  return term;
}

describe('commandAfterPrompt', () => {
  it('takes what follows the prompt', () => {
    expect(commandAfterPrompt('user@web-1:~$ ls -la')).toBe('ls -la');
    expect(commandAfterPrompt('❯ echo a > b')).toBe('echo a > b');
    expect(commandAfterPrompt('% git status        ✔  12:03:44')).toBe('git status');
    expect(commandAfterPrompt('plain output line')).toBeNull();
  });
});

describe('BlockTracker without shell integration', () => {
  it('starts a block on Enter at a prompt and ends it at the next one', () => {
    const term = fakeTerminal();
    const tracker = new BlockTracker(term);
    term.print('me@box:~$ ');
    term.type('ls');
    tracker.input('\r');
    term.print('\na.txt\nb.txt\nme@box:~$ ');
    const [ls] = tracker.blocks;
    expect(ls.command).toBe('ls');
    expect(tracker.range(ls)).toEqual({ top: 0, commandBottom: 0, bottom: 2 });
    expect(tracker.output(ls)).toBe('a.txt\nb.txt');

    term.type('pwd');
    tracker.input('\r');
    term.print('\n/home/me\nme@box:~$ ');
    expect(tracker.blocks.map((b) => b.command)).toEqual(['ls', 'pwd']);
    expect(tracker.range(tracker.blocks[0]).bottom).toBe(2);
    expect(tracker.output(tracker.blocks[1])).toBe('/home/me');
    expect(tracker.at(1)?.command).toBe('ls');
    expect(tracker.at(4)?.command).toBe('pwd');
  });

  it('ignores Enter on an empty prompt or in a program', () => {
    const term = fakeTerminal();
    const tracker = new BlockTracker(term);
    term.print('$ ');
    tracker.input('\r');
    term.print('\nsome question? ');
    term.type('yes');
    tracker.input('\r');
    expect(tracker.blocks).toEqual([]);
  });
});

describe('BlockTracker with shell integration', () => {
  it('reads the command between B and C and the exit status from D', () => {
    const term = fakeTerminal();
    const tracker = new BlockTracker(term);
    tracker.mark('A');
    term.print('~/src ❯ ');
    tracker.mark('B');
    term.type('make test');
    tracker.input('\r'); // ignored: the marks say it all
    term.print('\n');
    tracker.mark('C');
    term.print('FAIL x\n');
    tracker.mark('D;2');
    tracker.mark('A');
    term.print('~/src ❯ ');
    const [block] = tracker.blocks;
    expect(tracker.blocks).toHaveLength(1);
    expect(block).toMatchObject({ command: 'make test', exitCode: 2, running: false });
    expect(block.durationMs).toBeGreaterThanOrEqual(0);
    expect(tracker.output(block)).toBe('FAIL x');
    expect(tracker.range(block)).toEqual({ top: 0, commandBottom: 0, bottom: 1 });
  });

  it('makes no block for an empty command line', () => {
    const term = fakeTerminal();
    const tracker = new BlockTracker(term);
    tracker.mark('A');
    term.print('$ ');
    tracker.mark('B');
    term.print('\n');
    tracker.mark('C');
    tracker.mark('D;0');
    expect(tracker.blocks).toEqual([]);
  });
});

describe('BlockTracker.isRunning', () => {
  it('without shell integration, a block stops running once the prompt is back', () => {
    const term = fakeTerminal();
    const tracker = new BlockTracker(term);
    term.print('root@home:~# ');
    term.type('sleep 5');
    tracker.input('\r');
    term.print('\n');
    const [block] = tracker.blocks;
    expect(tracker.isRunning(block)).toBe(true);
    term.print('root@home:~# ');
    expect(tracker.isRunning(block)).toBe(false);
  });

  it('with shell integration, it runs until D', () => {
    const term = fakeTerminal();
    const tracker = new BlockTracker(term);
    tracker.mark('A');
    term.print('$ ');
    tracker.mark('B');
    term.type('make');
    term.print('\n');
    tracker.mark('C');
    const [block] = tracker.blocks;
    expect(tracker.isRunning(block)).toBe(true);
    tracker.mark('D;0');
    expect(tracker.isRunning(block)).toBe(false);
  });
});
