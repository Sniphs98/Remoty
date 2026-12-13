/**
 * Models sometimes write non-ASCII characters into tool-call and structured-output JSON
 * escaped twice: `"F\\u00fcr"` instead of `"Für"` (or `"Für"`). The JSON parses fine,
 * but the string then holds the six characters `ü`, and the answer reads
 * "Für" — seen with German umlauts in Claude Code's structured answers, whose text
 * is a tool input. Nothing on our side escapes anything: this undoes the model's slip.
 *
 * Only escapes of non-ASCII characters are decoded (a model has no reason to escape
 * `a`, so `A` is more likely meant literally), never one that follows another
 * backslash, and never inside Markdown code (`inline` or fenced), where `ä` may be
 * exactly what the command or script needs, e.g. `printf 'ä'`.
 */

const ESCAPE = /(\\+)u([0-9a-fA-F]{4})(?:\\u([0-9a-fA-F]{4}))?/g;

function decodeProse(text: string): string {
  return text.replace(ESCAPE, (match: string, slashes: string, hex: string, lowHex: string | undefined) => {
    // `\\u00e4`: an escaped backslash, then plain text.
    if (slashes.length % 2 === 0) return match;
    const lead = slashes.slice(0, -1);
    const code = parseInt(hex, 16);
    if (code < 0x80) return match;
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = lowHex === undefined ? NaN : parseInt(lowHex, 16);
      // A lone high surrogate would be a broken character: leave it as written.
      if (!(low >= 0xdc00 && low <= 0xdfff)) return match;
      return lead + String.fromCharCode(code, low);
    }
    // A lone low surrogate: leave it as written.
    if (code >= 0xdc00 && code <= 0xdfff) return match;
    const rest = lowHex === undefined ? '' : decodeProse(`\\u${lowHex}`);
    return lead + String.fromCharCode(code) + rest;
  });
}

/** `text` with the model's doubly escaped `\uXXXX` turned back into characters, Markdown
 *  code left as it is. */
export function decodeLiteralUnicodeEscapes(text: string): string {
  if (!text.includes('\\u')) return text;
  // Fenced blocks first (a fence may hold backticks), then inline code spans.
  return text
    .split(/(^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*(?:```|~~~)[ \t]*$|(?![\s\S])))/m)
    .map((part, i) => (i % 2 === 1 ? part : outsideInlineCode(part)))
    .join('');
}

/** Decodes `part` except inside its `inline code` spans. */
function outsideInlineCode(part: string): string {
  let out = '';
  let from = 0;
  for (const m of part.matchAll(/(`+)[\s\S]*?[^`]\1(?!`)/g)) {
    out += decodeProse(part.slice(from, m.index)) + m[0];
    from = m.index + m[0].length;
  }
  return out + decodeProse(part.slice(from));
}
