// How an SFTP pane shows its listing: sorted by a column, filtered by name, with or
// without hidden (dot) files — plus the column formats and the pure checks the tab runs
// before a transfer (what it would overwrite) and in the permissions dialog. Kept free
// of Svelte so it's unit-testable.

import type { FileEntryDto } from '$lib/bindings';

export type SortKey = 'name' | 'size' | 'mtime' | 'mode' | 'owner';

export interface ListView {
  sort: SortKey;
  descending: boolean;
  /** Shown are only names containing this, ignoring case. */
  filter: string;
  showHidden: boolean;
}

export const DEFAULT_VIEW: ListView = { sort: 'name', descending: false, filter: '', showHidden: true };

const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: 'accent', numeric: true });

/** A dot file, the Unix way of hiding one (`..` is the way up, never hidden). */
export function isHidden(entry: FileEntryDto): boolean {
  return entry.name.startsWith('.') && entry.name !== '..';
}

/** The entries as the pane shows them: `..` first, then folders before files, each
 *  group in the chosen column's order (ties by name); filtered and hidden ones left out. */
export function visibleEntries(entries: FileEntryDto[], view: ListView): FileEntryDto[] {
  const needle = view.filter.trim().toLowerCase();
  const shown = entries.filter(
    (e) => e.name === '..' || ((view.showHidden || !isHidden(e)) && (!needle || e.name.toLowerCase().includes(needle)))
  );
  const sign = view.descending ? -1 : 1;
  const byKey = (a: FileEntryDto, b: FileEntryDto): number => {
    switch (view.sort) {
      case 'size':
        return a.size - b.size;
      case 'mtime':
        return (a.mtime ?? 0) - (b.mtime ?? 0);
      case 'mode':
        return (a.mode ?? 0) - (b.mode ?? 0);
      case 'owner':
        return NAME_ORDER.compare(a.owner ?? '', b.owner ?? '');
      default:
        return 0;
    }
  };
  return shown.sort((a, b) => {
    if (a.name === '..') return -1;
    if (b.name === '..') return 1;
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    const key = byKey(a, b);
    if (key) return sign * key;
    // Ties by name, A to Z — reversed only when the name is what's sorted on.
    return (view.sort === 'name' ? sign : 1) * NAME_ORDER.compare(a.name, b.name);
  });
}

/** Permission bits as `ls -l` shows them: `rwxr-xr-x`, with setuid/setgid/sticky as
 *  s/S, s/S, t/T in the execute places. */
export function formatMode(mode: number | undefined): string {
  if (mode === undefined) return '';
  const triple = (bits: number, special: boolean, mark: string): string =>
    (bits & 4 ? 'r' : '-') +
    (bits & 2 ? 'w' : '-') +
    (special ? (bits & 1 ? mark : mark.toUpperCase()) : bits & 1 ? 'x' : '-');
  return (
    triple((mode >> 6) & 7, (mode & 0o4000) !== 0, 's') +
    triple((mode >> 3) & 7, (mode & 0o2000) !== 0, 's') +
    triple(mode & 7, (mode & 0o1000) !== 0, 't')
  );
}

/** Permission bits as octal digits, three (or four with special bits): `755`. */
export function modeToOctal(mode: number): string {
  return (mode & 0o7777).toString(8).padStart(3, '0');
}

/** Octal digits typed in the permissions dialog, or undefined when they aren't a mode. */
export function parseOctalMode(text: string): number | undefined {
  const t = text.trim();
  return /^[0-7]{3,4}$/.test(t) ? parseInt(t, 8) : undefined;
}

/** A modified time for the list: `2026-12-17 14:05`, local time. */
export function formatMtime(ms: number | undefined): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The names among `names` that `destination` (a folder's listing) already has — what
 *  a transfer into it would overwrite. */
export function existingNames(names: string[], destination: FileEntryDto[]): string[] {
  const there = new Set(destination.filter((e) => e.name !== '..').map((e) => e.name));
  return names.filter((n) => there.has(n));
}

/** The folder "Extract here" makes for an archive: its name without the archive
 *  ending (`site.tar.gz` → `site`), or undefined when it isn't an archive. */
export function extractFolderName(name: string): string | undefined {
  const lower = name.toLowerCase();
  const suffix = ['.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.tar.zst', '.tar', '.zip'].find(
    (s) => lower.endsWith(s) && lower.length > s.length
  );
  return suffix ? name.slice(0, name.length - suffix.length) : undefined;
}

/** The archive name "Compress" suggests: the one entry's name, or the folder's. */
export function archiveNameFor(names: string[], folder: string): string {
  const base = names.length === 1 ? names[0] : folder.replace(/\/+$/, '').split('/').pop() || 'archive';
  return `${base}.tar.gz`;
}

/** `name`, or `name 2`, `name 3`… — the first that `listing` doesn't have yet. */
export function freeName(name: string, listing: FileEntryDto[]): string {
  const taken = new Set(listing.map((e) => e.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`)) return `${name} ${i}`;
}
