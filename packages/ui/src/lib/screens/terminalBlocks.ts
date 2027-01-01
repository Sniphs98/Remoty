// Command blocks: each command typed into a terminal tab, together with what it printed,
// as one unit the view can outline and act on (copy the command or its output, run it
// again, ask the AI about it) — the way Warp, and Ghostty with its shell integration,
// show a session as a list of commands rather than a wall of text.
//
// Where a command starts and ends comes from one of two places:
//   - shell integration (OSC 133, see shellMarks.ts): the shell says where its prompt,
//     the command line and the output start, and how the command exited. Exact.
//   - without it, a guess: Enter pressed on a line that looks like a prompt starts a
//     block, and the next one ends it. Good for plain bash/zsh prompts; a program that
//     reads lines itself (a REPL, `read`) can produce a block too.
// As soon as a mark arrives, the tab switches to the first source for good.

import { readLines } from './aiCapture';

export interface BlockMarker {
  readonly line: number;
  readonly isDisposed: boolean;
  dispose(): void;
}

/** The slice of the terminal the tracker reads (a test passes a stand-in). */
export interface BlockTerminal {
  readonly rows: number;
  readonly buffer: {
    readonly active: {
      readonly type: 'normal' | 'alternate';
      readonly baseY: number;
      readonly cursorY: number;
      getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  registerMarker(cursorYOffset?: number): BlockMarker | undefined;
}

export interface CommandBlock {
  readonly id: number;
  /** The block's first row: the prompt (shell integration) or the command line. */
  readonly start: BlockMarker;
  /** Rows from `start` to the first output row. */
  readonly commandRows: number;
  readonly command: string;
  /** The first row after the output, once the command finished (shell integration). */
  end?: BlockMarker;
  /** Known with shell integration only. */
  exitCode?: number;
  /** How long it ran, known with shell integration only (C to D). */
  durationMs?: number;
  readonly startedAt: number;
  running: boolean;
}

/** A block's rows, absolute (0 = the oldest scrollback line), inclusive. */
export interface BlockRange {
  top: number;
  /** The last row of the command line. */
  commandBottom: number;
  bottom: number;
}

const PROMPT_END = /[$#%>❯»➜λ]\s/;
const PROMPT_AT_END = /[$#%>❯»➜λ]$/;
const MAX_BLOCKS = 1000;

/** The command typed after a prompt on `line`, or null if the line has no prompt. A
 *  right-hand prompt (zsh's RPROMPT: a clock, the exit code) is cut off — it is what
 *  follows a long run of spaces. */
export function commandAfterPrompt(line: string): string | null {
  // The first prompt character followed by a space ends the prompt; one further right
  // belongs to the command (`echo a > b`).
  const match = PROMPT_END.exec(line);
  if (!match) return null;
  return stripRightPrompt(line.slice(match.index + match[0].length));
}

export function stripRightPrompt(text: string): string {
  return text.replace(/\s{4,}\S.*$/, '').trim();
}

/** Whether the cursor's line is a fresh prompt (nothing typed yet, or something typed). */
export function looksLikePrompt(line: string): boolean {
  const text = line.trimEnd();
  return PROMPT_AT_END.test(text) || commandAfterPrompt(line) !== null;
}

export class BlockTracker {
  private list: CommandBlock[] = [];
  private nextId = 1;
  /** Shell integration seen in this tab. */
  integrated = false;
  /** Between OSC 133 A/B and C: the prompt being shown. */
  private prompt: { start: BlockMarker; inputLine?: number; promptLength?: number } | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly term: BlockTerminal,
    private readonly now: () => number = Date.now
  ) {}

  get blocks(): readonly CommandBlock[] {
    this.prune();
    return this.list;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private cursorLine(): number {
    const buf = this.term.buffer.active;
    return buf.baseY + buf.cursorY;
  }

  private lineText(y: number): string {
    return this.term.buffer.active.getLine(y)?.translateToString(true) ?? '';
  }

  /** An OSC 133 mark, as the terminal parsed it. */
  mark(payload: string): void {
    if (this.term.buffer.active.type === 'alternate') return;
    this.integrated = true;
    const [kind, ...rest] = payload.split(';');
    const line = this.cursorLine();
    switch (kind) {
      case 'A': {
        this.endRunning();
        this.prompt?.start.dispose();
        const start = this.term.registerMarker(0);
        this.prompt = start ? { start } : undefined;
        break;
      }
      case 'B': {
        if (!this.prompt) return;
        this.prompt.inputLine = line;
        this.prompt.promptLength = this.lineText(line).length;
        break;
      }
      case 'C': {
        const prompt = this.prompt;
        this.prompt = undefined;
        if (!prompt) return;
        const inputLine = prompt.inputLine ?? prompt.start.line;
        const typed = readLines(this.term, inputLine, line - 1);
        if (typed.length) typed[0] = typed[0].slice(prompt.promptLength ?? 0);
        const command = stripRightPrompt(typed.join('\n'));
        if (!command) {
          prompt.start.dispose();
          return;
        }
        this.push({
          start: prompt.start,
          commandRows: Math.max(1, line - prompt.start.line),
          command,
          startedAt: this.now(),
          running: true
        });
        break;
      }
      case 'D': {
        const last = this.list[this.list.length - 1];
        if (!last?.running) return;
        last.running = false;
        last.end = this.term.registerMarker(0);
        last.durationMs = this.now() - last.startedAt;
        const code = Number(rest[0]);
        if (rest[0] !== undefined && rest[0] !== '' && Number.isFinite(code)) last.exitCode = code;
        this.changed();
        break;
      }
    }
  }

  /** Keystrokes the user typed (onData) — the fallback without shell integration. */
  input(data: string): void {
    if (this.integrated || !data.includes('\r')) return;
    const buf = this.term.buffer.active;
    if (buf.type === 'alternate') return;
    const cursor = this.cursorLine();
    let top = cursor;
    while (top > 0 && buf.getLine(top)?.isWrapped) top--;
    const text = readLines(this.term, top, cursor).join('\n');
    const command = commandAfterPrompt(text);
    if (!command) return;
    this.endRunning(top);
    const start = this.term.registerMarker(top - cursor);
    if (!start) return;
    this.push({ start, commandRows: cursor - top + 1, command, startedAt: this.now(), running: true });
  }

  private push(block: Omit<CommandBlock, 'id'>): void {
    this.list.push({ id: this.nextId++, ...block });
    while (this.list.length > MAX_BLOCKS) this.list.shift()?.start.dispose();
    this.changed();
  }

  /** Ends a block that never got its D (no shell integration, or the shell was killed). */
  private endRunning(beforeLine?: number): void {
    const last = this.list[this.list.length - 1];
    if (!last?.running) return;
    last.running = false;
    if (beforeLine !== undefined && !this.integrated) {
      last.end = this.term.registerMarker(beforeLine - this.cursorLine());
    } else {
      last.end = this.term.registerMarker(0);
    }
  }

  /** Drops blocks whose rows left the scrollback (or were cleared away). */
  private prune(): void {
    const buf = this.term.buffer.active;
    const last = buf.baseY + this.term.rows;
    const before = this.list.length;
    this.list = this.list.filter((b) => {
      const keep = !b.start.isDisposed && b.start.line < last;
      if (!keep) b.start.dispose();
      return keep;
    });
    if (this.list.length !== before) queueMicrotask(() => this.changed());
  }

  range(block: CommandBlock): BlockRange {
    const top = block.start.line;
    const commandBottom = top + block.commandRows - 1;
    let bottom: number;
    if (block.end && !block.end.isDisposed) {
      bottom = block.end.line - 1;
    } else {
      const cursor = this.cursorLine();
      // Still the newest block: down to the live prompt, which isn't part of it.
      bottom = cursor;
      if (cursor > commandBottom && looksLikePrompt(this.lineText(cursor))) bottom = cursor - 1;
      const next = this.list[this.list.indexOf(block) + 1];
      if (next) bottom = Math.min(bottom, next.start.line - 1);
    }
    // A prompt drawn over two rows (powerlevel10k's): its first row is the previous
    // block's last row, with nothing in it worth outlining — trim trailing blanks.
    while (bottom > commandBottom && !this.lineText(bottom).trim()) bottom--;
    return { top, commandBottom, bottom: Math.max(bottom, commandBottom) };
  }

  /** Whether the block's command still runs. With shell integration the shell says so
   *  (C without D yet). Without it, nothing marks the end: the newest block counts as
   *  running only while no prompt is back on the cursor's line. */
  isRunning(block: CommandBlock): boolean {
    if (!block.running) return false;
    if (this.integrated) return true;
    if (this.list[this.list.length - 1] !== block) return false;
    const cursor = this.cursorLine();
    const commandBottom = block.start.line + block.commandRows - 1;
    return cursor <= commandBottom || !looksLikePrompt(this.lineText(cursor));
  }

  /** How many characters the block's first row holds (prompt and command). */
  headerLength(block: CommandBlock): number {
    return this.lineText(block.start.line).length;
  }

  output(block: CommandBlock): string {
    const { commandBottom, bottom } = this.range(block);
    if (bottom <= commandBottom) return '';
    const lines = readLines(this.term, commandBottom + 1, bottom);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join('\n');
  }

  /** The block covering absolute row `line`, if any. */
  at(line: number): CommandBlock | undefined {
    for (const block of this.blocks) {
      const { top, bottom } = this.range(block);
      if (line >= top && line <= bottom) return block;
    }
    return undefined;
  }

  dispose(): void {
    for (const block of this.list) {
      block.start.dispose();
      block.end?.dispose();
    }
    this.prompt?.start.dispose();
    this.list = [];
    this.listeners.clear();
  }
}
