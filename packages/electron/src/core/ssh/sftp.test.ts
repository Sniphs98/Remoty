import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { archiveSuffix, compressCommand, extractCommand, ownerFromLongname, renameLocal, copyCommand, guardTransferPaths, isSafeLocalName, planFolderDownload, type RemoteListing, listLocalDir, posixParent, previewLocalFile, sortEntries, throttleProgress, type FileEntry } from './sftp.js';

// sftp.rs is almost entirely I/O against a live SFTP session (untestable
// without a real server); this ports what's pure or exercisable against the
// real local filesystem: the sort order, the ".." parent computation, the
// transfer path guards, and the local-fs helpers.

function entry(name: string, isDir: boolean): FileEntry {
  return { name, path: `/x/${name}`, size: 0, isDir };
}

describe('sortEntries', () => {
  it('puts ".." first, then dirs before files, case-insensitively', () => {
    const entries = [entry('zeta.txt', false), entry('Alpha', true), entry('beta.txt', false), entry('..', true), entry('bravo', true)];
    sortEntries(entries);
    expect(entries.map((e) => e.name)).toEqual(['..', 'Alpha', 'bravo', 'beta.txt', 'zeta.txt']);
  });
});

describe('posixParent', () => {
  it('root has no parent', () => {
    expect(posixParent('/')).toBeUndefined();
  });

  it('a top-level directory\'s parent is root', () => {
    expect(posixParent('/home')).toBe('/');
  });

  it('a nested directory\'s parent is its container', () => {
    expect(posixParent('/home/user')).toBe('/home');
  });

  it('a trailing slash is ignored', () => {
    expect(posixParent('/home/user/')).toBe('/home');
  });

  it('a relative single-component path has an empty parent', () => {
    expect(posixParent('home')).toBe('');
  });
});

describe('guardTransferPaths', () => {
  it('rejects a literal ".." path component in the local path', () => {
    expect(() => guardTransferPaths('../etc/passwd', '/remote/file', 'destination')).toThrow(/\.\./);
    expect(() => guardTransferPaths('foo/../bar', '/remote/file', 'source')).toThrow(/\.\./);
  });

  it('does not reject a filename that merely contains ".." as a substring', () => {
    expect(() => guardTransferPaths('my..file.txt', '/remote/file', 'destination')).not.toThrow();
  });

  it('rejects a null byte in either path', () => {
    expect(() => guardTransferPaths('/tmp/f\0ile', '/remote/file', 'destination')).toThrow(/null/);
    expect(() => guardTransferPaths('/tmp/file', '/remote/f\0ile', 'source')).toThrow(/null/);
  });

  it('accepts an ordinary local/remote pair', () => {
    expect(() => guardTransferPaths('/tmp/file.txt', '/remote/file.txt', 'destination')).not.toThrow();
  });
});

describe('copyCommand', () => {
  it('copies recursively, keeping modes and times, with the paths quoted after --', () => {
    expect(copyCommand('/srv/a b', '/srv/dst/a b')).toBe("cp -Rp -- '/srv/a b' '/srv/dst/a b'");
  });

  it('escapes a single quote inside a path', () => {
    expect(copyCommand("/srv/it's", '/x')).toBe("cp -Rp -- '/srv/it'\\''s' '/x'");
  });

  it('keeps shell syntax in a name inert', () => {
    expect(copyCommand('/srv/$(rm -rf ~)', '/x')).toBe("cp -Rp -- '/srv/$(rm -rf ~)' '/x'");
  });

  it('rejects a null byte', () => {
    expect(() => copyCommand('/srv/a\0b', '/x')).toThrow(/null/);
  });
});

describe('local filesystem helpers', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'remoty-sftp-local-'));
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('listLocalDir sorts dirs-first, case-insensitively, with a ".." entry', async () => {
    await mkdir(join(tmp, 'Zdir'));
    await mkdir(join(tmp, 'adir'));
    await writeFile(join(tmp, 'file.txt'), 'hello');
    await writeFile(join(tmp, 'Afile.txt'), 'hello');

    const entries = await listLocalDir(tmp);
    const names = entries.map((e) => e.name);
    expect(names[0]).toBe('..');
    // dirs (adir, Zdir) before files (Afile.txt, file.txt), each group alpha
    // case-insensitive.
    expect(names).toEqual(['..', 'adir', 'Zdir', 'Afile.txt', 'file.txt']);
  });

  it('listLocalDir reports file sizes', async () => {
    await writeFile(join(tmp, 'data.bin'), Buffer.alloc(1234));
    const entries = await listLocalDir(tmp);
    const file = entries.find((e) => e.name === 'data.bin');
    expect(file?.size).toBe(1234);
    expect(file?.isDir).toBe(false);
  });

  it('previewLocalFile reads up to 4096 bytes as UTF-8', async () => {
    await writeFile(join(tmp, 'small.txt'), 'hello world');
    expect(await previewLocalFile(join(tmp, 'small.txt'))).toBe('hello world');

    const big = 'x'.repeat(5000);
    await writeFile(join(tmp, 'big.txt'), big);
    const preview = await previewLocalFile(join(tmp, 'big.txt'));
    expect(preview.length).toBe(4096);
  });
});

describe('throttleProgress', () => {
  function harness(): { calls: [number, number][]; report: (done: number, total: number) => void; advance: (ms: number) => void } {
    let clock = 0;
    const calls: [number, number][] = [];
    const report = throttleProgress((done, total) => calls.push([done, total]), 100, () => clock);
    return { calls, report, advance: (ms) => (clock += ms) };
  }

  it('passes the first report, then at most one per interval', () => {
    const { calls, report, advance } = harness();
    report(1, 10);
    report(2, 10);
    advance(50);
    report(3, 10);
    advance(50);
    report(4, 10);
    expect(calls).toEqual([
      [1, 10],
      [4, 10]
    ]);
  });

  it('always passes the completing report, however soon it follows', () => {
    const { calls, report } = harness();
    report(5, 10);
    report(10, 10);
    expect(calls).toEqual([
      [5, 10],
      [10, 10]
    ]);
  });
});

describe('planFolderDownload', () => {
  const tree: Record<string, RemoteListing[]> = {
    '/srv/site': [
      { name: '.', kind: 'dir', size: 0 },
      { name: '..', kind: 'dir', size: 0 },
      { name: 'index.html', kind: 'file', size: 10 },
      { name: 'assets', kind: 'dir', size: 0 },
      { name: 'current', kind: 'link', size: 0 },
      { name: 'latest.log', kind: 'link', size: 0 },
      { name: 'sock', kind: 'other', size: 0 }
    ],
    '/srv/site/assets': [
      { name: 'app.js', kind: 'file', size: 32 },
      { name: 'empty', kind: 'dir', size: 0 }
    ],
    '/srv/site/assets/empty': []
  };
  const list = async (path: string): Promise<RemoteListing[]> => tree[path] ?? [];
  const statLink = async (path: string) =>
    path.endsWith('/current') ? { isDir: true, isFile: false, size: 0 } : { isDir: false, isFile: true, size: 5 };

  it('lists every file and subfolder below the folder, with the bytes in all', async () => {
    const plan = await planFolderDownload('/srv/site', list, statLink, 'linux');
    expect(plan.dirs).toEqual([['assets'], ['assets', 'empty']]);
    expect(plan.files).toEqual([
      { rel: ['index.html'], remote: '/srv/site/index.html', size: 10 },
      { rel: ['assets', 'app.js'], remote: '/srv/site/assets/app.js', size: 32 },
      { rel: ['latest.log'], remote: '/srv/site/latest.log', size: 5 }
    ]);
    expect(plan.total).toBe(47);
  });

  it('follows a link to a file but not one to a folder', async () => {
    const plan = await planFolderDownload('/srv/site', list, statLink, 'linux');
    expect(plan.files.map((f) => f.rel.join('/'))).toContain('latest.log');
    expect(plan.dirs.map((d) => d.join('/'))).not.toContain('current');
  });

  it('refuses a name this computer cannot hold, before anything is written', async () => {
    const odd = async (): Promise<RemoteListing[]> => [{ name: 'a\\b.txt', kind: 'file', size: 1 }];
    await expect(planFolderDownload('/x', odd, statLink, 'win32')).rejects.toThrow(/cannot save/);
    await expect(planFolderDownload('/x', odd, statLink, 'linux')).resolves.toMatchObject({ total: 1 });
  });
});

describe('isSafeLocalName', () => {
  it('rejects names that would leave the destination folder', () => {
    for (const name of ['', '.', '..', 'a/b', 'nul\0']) expect(isSafeLocalName(name, 'linux')).toBe(false);
    expect(isSafeLocalName('..\\evil', 'win32')).toBe(false);
    expect(isSafeLocalName('my..file.txt', 'linux')).toBe(true);
  });
});

describe('archives', () => {
  it('packs names from inside their folder, quoted, after --', () => {
    expect(compressCommand('/srv/my app', ['-a', "it's"], '/srv/my app/out.tar.gz')).toBe(
      `cd -- '/srv/my app' && tar -czf '/srv/my app/out.tar.gz' -- '-a' 'it'\\''s'`
    );
    expect(() => compressCommand('/srv', [], '/srv/x.tar.gz')).toThrow(/nothing/);
    expect(() => compressCommand('/srv', ['a/b'], '/srv/x.tar.gz')).toThrow(/one folder/);
  });

  it('knows which names are archives', () => {
    expect(archiveSuffix('site.TAR.GZ')).toBe('.tar.gz');
    expect(archiveSuffix('a.tgz')).toBe('.tgz');
    expect(archiveSuffix('a.zip')).toBe('.zip');
    expect(archiveSuffix('a.gz')).toBeUndefined();
    expect(archiveSuffix('.zip')).toBeUndefined();
  });

  it('unpacks into a new folder: unzip for zip, tar for the rest', () => {
    expect(extractCommand('/srv/a.zip', '/srv/a')).toBe(`mkdir -- '/srv/a' && unzip -q '/srv/a.zip' -d '/srv/a'`);
    expect(extractCommand('/srv/a.tar.xz', '/srv/a')).toBe(`mkdir -- '/srv/a' && tar -xf '/srv/a.tar.xz' -C '/srv/a'`);
    expect(() => extractCommand('a.zip', '/srv/a')).toThrow(/absolute/);
    expect(() => extractCommand('/srv/a.txt', '/srv/a')).toThrow(/not an archive/);
  });
});

describe('ownerFromLongname', () => {
  it('reads the owner column of an ls -l style line', () => {
    expect(ownerFromLongname('-rw-r--r--    1 alice    staff        42 Jan  1 12:00 notes.txt')).toBe('alice');
    expect(ownerFromLongname('drwxr-xr-x 2 root root 4096 Jan 1 2025 etc')).toBe('root');
    expect(ownerFromLongname('notes.txt')).toBeUndefined();
    expect(ownerFromLongname(undefined)).toBeUndefined();
  });
});

describe('renameLocal', () => {
  it('renames, but never over an existing entry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'remoty-rn-'));
    try {
      await writeFile(join(dir, 'a'), 'A');
      await writeFile(join(dir, 'b'), 'B');
      await expect(renameLocal(join(dir, 'a'), join(dir, 'b'))).rejects.toThrow(/already exists/);
      await renameLocal(join(dir, 'a'), join(dir, 'c'));
      expect((await listLocalDir(dir)).map((e) => e.name)).toEqual(['..', 'b', 'c']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
