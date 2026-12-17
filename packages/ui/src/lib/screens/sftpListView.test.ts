import { describe, expect, it } from 'vitest';
import type { FileEntryDto } from '$lib/bindings';
import {
  archiveNameFor,
  freeName,
  DEFAULT_VIEW,
  existingNames,
  extractFolderName,
  formatMode,
  formatMtime,
  modeToOctal,
  parseOctalMode,
  visibleEntries
} from './sftpListView';

const e = (name: string, isDir: boolean, extra: Partial<FileEntryDto> = {}): FileEntryDto => ({
  name,
  path: `/x/${name}`,
  size: 0,
  isDir,
  ...extra
});

const entries = [
  e('b.log', false, { size: 30, mtime: 3, owner: 'root' }),
  e('..', true),
  e('.env', false, { size: 5, mtime: 9, owner: 'alice' }),
  e('src', true, { mtime: 1 }),
  e('a.txt', false, { size: 10, mtime: 7, owner: 'bob' }),
  e('file10', false, { size: 1 }),
  e('file2', false, { size: 1 })
];
const names = (list: FileEntryDto[]) => list.map((x) => x.name);

describe('visibleEntries', () => {
  it('puts .. first and folders before files, names in natural order', () => {
    expect(names(visibleEntries(entries, DEFAULT_VIEW))).toEqual(['..', 'src', '.env', 'a.txt', 'b.log', 'file2', 'file10']);
  });

  it('sorts by a column either way, folders still first', () => {
    expect(names(visibleEntries(entries, { ...DEFAULT_VIEW, sort: 'size', descending: true }))).toEqual([
      '..', 'src', 'b.log', 'a.txt', '.env', 'file2', 'file10'
    ]);
    expect(names(visibleEntries(entries, { ...DEFAULT_VIEW, sort: 'mtime' })).slice(2)).toEqual(['file2', 'file10', 'b.log', 'a.txt', '.env']);
  });

  it('filters by name, ignoring case, and can hide dot files', () => {
    expect(names(visibleEntries(entries, { ...DEFAULT_VIEW, filter: 'FILE' }))).toEqual(['..', 'file2', 'file10']);
    expect(names(visibleEntries(entries, { ...DEFAULT_VIEW, showHidden: false }))).not.toContain('.env');
    expect(names(visibleEntries(entries, { ...DEFAULT_VIEW, showHidden: false }))).toContain('..');
  });
});

describe('formats', () => {
  it('shows modes like ls -l and as octal', () => {
    expect(formatMode(0o755)).toBe('rwxr-xr-x');
    expect(formatMode(0o640)).toBe('rw-r-----');
    expect(formatMode(0o4755)).toBe('rwsr-xr-x');
    expect(formatMode(0o1777)).toBe('rwxrwxrwt');
    expect(formatMode(0o1666)).toBe('rw-rw-rwT');
    expect(formatMode(undefined)).toBe('');
    expect(modeToOctal(0o644)).toBe('644');
    expect(modeToOctal(0o4755)).toBe('4755');
  });

  it('reads typed octal modes', () => {
    expect(parseOctalMode('750')).toBe(0o750);
    expect(parseOctalMode(' 2775 ')).toBe(0o2775);
    expect(parseOctalMode('79')).toBeUndefined();
    expect(parseOctalMode('888')).toBeUndefined();
  });

  it('shows a modified time to the minute', () => {
    expect(formatMtime(new Date(2026, 11, 17, 9, 5).getTime())).toBe('2026-12-17 09:05');
    expect(formatMtime(undefined)).toBe('');
  });
});

describe('transfers and archives', () => {
  it('finds what a transfer would overwrite', () => {
    expect(existingNames(['a.txt', 'new.txt', '..'], entries)).toEqual(['a.txt']);
  });

  it('names the folder an archive extracts into, and the archive a compress makes', () => {
    expect(extractFolderName('site.tar.gz')).toBe('site');
    expect(extractFolderName('Backup.ZIP')).toBe('Backup');
    expect(extractFolderName('notes.txt')).toBeUndefined();
    expect(archiveNameFor(['logs'], '/var')).toBe('logs.tar.gz');
    expect(archiveNameFor(['a', 'b'], '/var/www/')).toBe('www.tar.gz');
    expect(archiveNameFor(['a', 'b'], '/')).toBe('archive.tar.gz');
  });
});

describe('freeName', () => {
  it('numbers a name already taken', () => {
    expect(freeName('site', [e('site', true), e('site 2', true)])).toBe('site 3');
    expect(freeName('new', [e('site', true)])).toBe('new');
  });
});
