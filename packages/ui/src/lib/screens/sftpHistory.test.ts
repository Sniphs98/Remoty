import { describe, expect, it } from 'vitest';
import { back, EMPTY_HISTORY, forward, visit, type History } from './sftpHistory';

function walk(...paths: string[]): History {
  return paths.reduce(visit, EMPTY_HISTORY);
}

describe('pane history', () => {
  it('starts with nowhere to go back or forward to', () => {
    const h = walk('/');
    expect(back(h)).toBeNull();
    expect(forward(h)).toBeNull();
  });

  it('goes back through the folders visited, and forward again', () => {
    const h = walk('/', '/var', '/var/www');
    const b1 = back(h)!;
    expect(b1.path).toBe('/var');
    const b2 = back(b1.history)!;
    expect(b2.path).toBe('/');
    expect(back(b2.history)).toBeNull();

    const f1 = forward(b2.history)!;
    expect(f1.path).toBe('/var');
    expect(forward(f1.history)!.path).toBe('/var/www');
  });

  it('forgets the forward folders once it goes somewhere new', () => {
    const h = walk('/', '/var', '/var/www');
    const b = back(h)!.history;
    const next = visit(b, '/etc');
    expect(forward(next)).toBeNull();
    expect(back(next)!.path).toBe('/var');
  });

  it('a refresh of the same folder adds nothing', () => {
    const h = walk('/', '/var', '/var');
    expect(h.back).toEqual(['/']);
  });

  it('remembers at most 100 folders back', () => {
    const h = walk(...Array.from({ length: 150 }, (_, i) => `/d${i}`));
    expect(h.back).toHaveLength(100);
    expect(h.back[0]).toBe('/d49');
  });
});
