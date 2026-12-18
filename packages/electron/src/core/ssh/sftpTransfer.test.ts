import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isCanceled, isSafeRemoteName, planLocalFolder, runFolderTransfer, TransferCanceled, type FolderPlan } from './sftpTransfer.js';

describe('planLocalFolder', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'remoty-plan-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists files and folders below the folder, follows file links but not folder links', async () => {
    await writeFile(join(dir, 'a.txt'), 'alpha');
    await mkdir(join(dir, 'sub', 'empty'), { recursive: true });
    await writeFile(join(dir, 'sub', 'b.txt'), 'bravo!');
    await symlink(join(dir, 'a.txt'), join(dir, 'link.txt'));
    await symlink(join(dir, 'sub'), join(dir, 'loop'));
    const plan = await planLocalFolder(dir);
    expect(plan.dirs).toEqual([['sub'], ['sub', 'empty']]);
    expect(plan.files.map((f) => [f.rel.join('/'), f.size])).toEqual([
      ['a.txt', 5],
      ['link.txt', 5],
      ['sub/b.txt', 6]
    ]);
    expect(plan.total).toBe(16);
  });
});

describe('isSafeRemoteName', () => {
  it('rejects names that would leave the destination folder', () => {
    for (const name of ['', '.', '..', 'a/b', 'x\0']) expect(isSafeRemoteName(name)).toBe(false);
    expect(isSafeRemoteName('a\\b')).toBe(true);
  });
});

describe('runFolderTransfer', () => {
  const plan: FolderPlan = {
    dirs: [],
    files: Array.from({ length: 6 }, (_, i) => ({ rel: [`f${i}`], size: 10 })),
    total: 60
  };

  it('copies every file and reports progress across the whole folder', async () => {
    const copied: string[] = [];
    const reports: Array<[number, number]> = [];
    await runFolderTransfer(
      plan,
      async (file, step) => {
        step(5);
        copied.push(file.rel[0]);
      },
      (done, total) => reports.push([done, total]),
      undefined,
      2
    );
    expect(copied.sort()).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    expect(reports[0]).toEqual([0, 60]);
    expect(reports.at(-1)).toEqual([60, 60]);
  });

  it('stops starting files once canceled, and says so', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const run = runFolderTransfer(
      plan,
      async (file) => {
        started.push(file.rel[0]);
        if (started.length === 2) controller.abort();
        await new Promise((r) => setTimeout(r, 5));
      },
      () => {},
      controller.signal,
      1
    );
    await expect(run).rejects.toBeInstanceOf(TransferCanceled);
    expect(started).toEqual(['f0', 'f1']);
    expect(isCanceled(new TransferCanceled())).toBe(true);
    expect(isCanceled(new Error('x'))).toBe(false);
  });

  it('stops at the first failure', async () => {
    const started: string[] = [];
    const run = runFolderTransfer(
      plan,
      async (file) => {
        started.push(file.rel[0]);
        if (file.rel[0] === 'f1') throw new Error('disk full');
      },
      () => {},
      undefined,
      1
    );
    await expect(run).rejects.toThrow('disk full');
    expect(started).toEqual(['f0', 'f1']);
  });
});
