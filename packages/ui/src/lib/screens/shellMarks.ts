// Shell-integration marks (OSC 133, the "FinalTerm" sequences that Ghostty, kitty,
// WezTerm, iTerm2 and powerlevel10k's `POWERLEVEL9K_TERM_SHELL_INTEGRATION` emit):
//   ESC ] 133 ; A ST   the prompt starts
//   ESC ] 133 ; B ST   the prompt ends, the command line starts
//   ESC ] 133 ; C ST   the command runs, its output starts
//   ESC ] 133 ; D ; n ST   the command finished with exit status n
// ST is BEL or ESC \. xterm.js hands these to an OSC handler; ghostty-web has no hook for
// them, so its adapter finds them in the byte stream with this scanner and splits the
// write there — it parses synchronously, so the cursor is exactly where the mark was.

const PREFIX = [0x1b, 0x5d, 0x31, 0x33, 0x33, 0x3b]; // ESC ] 1 3 3 ;
const BEL = 0x07;
const ESC = 0x1b;
const BACKSLASH = 0x5c;
const MAX_PAYLOAD = 256;

export interface ShellMark {
  /** Where in the chunk the mark's terminator ends (the split point). */
  end: number;
  /** What follows `133;`, e.g. `A`, `D;0`. */
  payload: string;
}

/** Finds OSC 133 marks across chunk boundaries. */
export class ShellMarkScanner {
  /** How much of PREFIX matched so far (PREFIX.length = inside the payload). */
  private matched = 0;
  private payload = '';
  /** An ESC inside the payload, waiting for its `\`. */
  private escPending = false;

  scan(data: Uint8Array | string): ShellMark[] {
    const marks: ShellMark[] = [];
    const at = typeof data === 'string' ? (i: number) => data.charCodeAt(i) : (i: number) => data[i];
    for (let i = 0; i < data.length; i++) {
      const c = at(i);
      if (this.matched < PREFIX.length) {
        if (c === PREFIX[this.matched]) this.matched++;
        else this.matched = c === PREFIX[0] ? 1 : 0;
        continue;
      }
      if (this.escPending) {
        this.escPending = false;
        if (c === BACKSLASH) marks.push({ end: i + 1, payload: this.payload });
        this.reset(c === ESC ? 1 : 0);
        continue;
      }
      if (c === BEL) {
        marks.push({ end: i + 1, payload: this.payload });
        this.reset(0);
      } else if (c === ESC) {
        this.escPending = true;
      } else if (this.payload.length < MAX_PAYLOAD) {
        this.payload += String.fromCharCode(c);
      } else {
        this.reset(0); // not a mark after all
      }
    }
    return marks;
  }

  private reset(matched: number): void {
    this.matched = matched;
    this.payload = '';
    this.escPending = false;
  }
}
