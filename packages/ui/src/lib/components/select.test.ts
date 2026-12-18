import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A bare `<select>` is drawn by the platform, not by the theme: the closed field and,
// above all, its open list look like the OS instead of the app. Dropdowns go through
// `Select.svelte`, which is shadcn-svelte's Select (bits-ui, in ./ui/select) — so guard
// it structurally, the way the colour-token rule is guarded.
const SRC = fileURLToPath(new URL('../..', import.meta.url));
const COMPONENT = 'lib/components/Select.svelte';

function svelteFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.svelte'))
    .map((f) => join(SRC, f));
}

describe('select controls', () => {
  it('no component renders a raw <select>', () => {
    const files = svelteFiles();
    expect(files.length).toBeGreaterThan(0);

    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes('<select'));
    expect(offenders).toEqual([]);
  });

  it('Select.svelte is the shadcn-svelte Select', () => {
    const source = readFileSync(join(SRC, COMPONENT), 'utf8');
    expect(source).toContain("from './ui/select'");
    expect(source).not.toContain('<option');
  });
});
