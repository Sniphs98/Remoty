import { describe, expect, it } from 'vitest';

import { decodeLiteralUnicodeEscapes as decode } from './unicodeEscapes.js';

describe('decodeLiteralUnicodeEscapes', () => {
  it('decodes umlauts a model escaped twice', () => {
    expect(decode('Finale \\u00dcbersicht und zwei optionale Aufr\\u00e4umbefehle.')).toBe('Finale Übersicht und zwei optionale Aufräumbefehle.');
    expect(decode('Der Timer l\\u00e4uft, rasdaemon \\u00fcberwacht die Hardware. abschlie\\u00dfende')).toBe(
      'Der Timer läuft, rasdaemon überwacht die Hardware. abschließende'
    );
  });

  it('leaves text without escapes alone', () => {
    const text = 'Schon richtig: Übersicht, **fett**, `code`.';
    expect(decode(text)).toBe(text);
  });

  it('joins surrogate pairs and keeps broken ones as written', () => {
    expect(decode('Fertig \\ud83c\\udf89')).toBe('Fertig 🎉');
    expect(decode('kaputt \\ud83c allein')).toBe('kaputt \\ud83c allein');
    expect(decode('\\u00e4\\u00f6')).toBe('äö');
  });

  it('keeps ASCII escapes and escaped backslashes', () => {
    expect(decode('Tab ist \\u0009, A ist \\u0041')).toBe('Tab ist \\u0009, A ist \\u0041');
    expect(decode('literal \\\\u00e4 bleibt')).toBe('literal \\\\u00e4 bleibt');
    expect(decode('nach \\\\\\u00e4')).toBe('nach \\\\ä');
  });

  it('leaves Markdown code as it is', () => {
    expect(decode("Gib `printf '\\u00e4'` ein, dann f\\u00fcr dich")).toBe("Gib `printf '\\u00e4'` ein, dann für dich");
    expect(decode("Vor\\u00fcbung:\n```bash\necho -e '\\u00e4'\n```\nDanach sch\\u00f6n")).toBe("Vorübung:\n```bash\necho -e '\\u00e4'\n```\nDanach schön");
    expect(decode("Offen:\n```\nprintf '\\u00e4'")).toBe("Offen:\n```\nprintf '\\u00e4'");
  });
});
