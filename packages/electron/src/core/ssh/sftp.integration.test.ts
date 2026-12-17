import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SftpManager } from './sftp.js';
import { testTargetHost } from '../../testSupport/sshTestTarget.js';

// Runs against the disposable local SSH test container (`docker compose up -d --build`
// at the repo root — see docker/ssh-test-target/README.md). Opt-in only —
// `npm run test:integration`.

describe('SftpManager against the test target', () => {
  let manager: SftpManager | undefined;

  afterEach(() => {
    manager?.disconnect();
    manager = undefined;
  });

  it('lists the seeded home directory', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const entries = await manager.listDir('/home/remoty');
    expect(entries.map((e) => e.name)).toEqual(expect.arrayContaining(['config.yml', 'www']));
  });

  it('round-trips write, read, rename, and delete on a fresh directory', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const dir = `/home/remoty/it-${Date.now()}`;
    await manager.mkdir(dir);

    const original = `${dir}/note.txt`;
    const content = 'hello from the integration test\n';
    await manager.writeFile(original, content);
    expect(await manager.readFile(original)).toBe(content);

    const renamed = `${dir}/renamed.txt`;
    await manager.rename(original, renamed);
    expect(await manager.readFile(renamed)).toBe(content);

    const listed = await manager.listDir(dir);
    expect(listed.map((e) => e.name)).toContain('renamed.txt');

    await manager.delete(renamed);
    await manager.delete(dir); // empty now — delete() falls back to rmdir
    const remaining = await manager.listDir('/home/remoty');
    expect(remaining.map((e) => e.name)).not.toContain(dir.split('/').pop());
  });

  it('copies a folder on the host, and refuses to overwrite', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const dir = `/home/remoty/it-cp-${Date.now()}`;
    await m.mkdir(dir);
    try {
      await m.mkdir(`${dir}/src it's`);
      await m.writeFile(`${dir}/src it's/a.txt`, 'copied\n');
      await m.mkdir(`${dir}/dst`);

      await m.copy(`${dir}/src it's`, `${dir}/dst/src it's`);
      expect(await m.readFile(`${dir}/dst/src it's/a.txt`)).toBe('copied\n');
      // The original stays where it was.
      expect(await m.readFile(`${dir}/src it's/a.txt`)).toBe('copied\n');

      await expect(m.copy(`${dir}/src it's`, `${dir}/dst/src it's`)).rejects.toThrow(/already exists/);
    } finally {
      for (const path of [`${dir}/dst/src it's/a.txt`, `${dir}/dst/src it's`, `${dir}/dst`, `${dir}/src it's/a.txt`, `${dir}/src it's`, dir]) {
        await m.delete(path).catch(() => {});
      }
    }
  });

  it('readPreview truncates; readFile does not', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const dir = `/home/remoty/it-${Date.now()}`;
    await manager.mkdir(dir);
    const path = `${dir}/big.txt`;
    const content = 'x'.repeat(5000); // over readPreview's 4096-byte cap
    await manager.writeFile(path, content);

    expect((await manager.readPreview(path)).length).toBe(4096);
    expect(await manager.readFile(path)).toBe(content);

    await manager.delete(path);
    await manager.delete(dir);
  });
  it('runs uploads, downloads and deletes side by side on one session, each intact', async () => {
    // What the renderer's parallel batches do (stores/sftpQueue.ts): several ops in
    // flight on the one SFTP channel at once, distinct paths, every byte in the right file.
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const local = await mkdtemp(join(tmpdir(), 'remoty-par-'));
    const dir = `/home/remoty/it-par-${Date.now()}`;
    await m.mkdir(dir);
    try {
      const names = Array.from({ length: 8 }, (_, i) => `f${i}.bin`);
      const content = (i: number): Buffer => Buffer.alloc(200_000 + i * 1000, i + 1);
      await Promise.all(names.map((n, i) => writeFile(join(local, n), content(i))));

      await Promise.all(names.map((n) => m.upload(join(local, n), `${dir}/${n}`, () => {})));
      await Promise.all(names.map((n) => m.download(`${dir}/${n}`, join(local, `back-${n}`), () => {})));
      for (const [i, n] of names.entries()) expect((await readFile(join(local, `back-${n}`))).equals(content(i))).toBe(true);

      await Promise.all(names.map((n) => m.delete(`${dir}/${n}`)));
      expect(await m.listDir(dir)).toEqual([expect.objectContaining({ name: '..' })]);
    } finally {
      await m.delete(dir).catch(() => {});
      await rm(local, { recursive: true, force: true });
    }
  });

  it('downloads a whole folder, nested folders and all, with progress across it', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const local = await mkdtemp(join(tmpdir(), 'remoty-dir-'));
    const dir = `/home/remoty/it-dir-${Date.now()}`;
    try {
      await m.mkdir(dir);
      await m.mkdir(`${dir}/sub`);
      await m.mkdir(`${dir}/sub/empty`);
      await m.writeFile(`${dir}/a.txt`, 'alpha');
      await m.writeFile(`${dir}/sub/b.txt`, 'bravo!');

      const reports: Array<[number, number]> = [];
      await m.downloadDir(dir, join(local, 'copy'), (done, total) => reports.push([done, total]));

      expect(await readFile(join(local, 'copy', 'a.txt'), 'utf-8')).toBe('alpha');
      expect(await readFile(join(local, 'copy', 'sub', 'b.txt'), 'utf-8')).toBe('bravo!');
      expect(await readdir(join(local, 'copy', 'sub', 'empty'))).toEqual([]);
      expect(reports.at(-1)).toEqual([11, 11]);
    } finally {
      await m.delete(`${dir}/sub/b.txt`).catch(() => {});
      await m.delete(`${dir}/sub/empty`).catch(() => {});
      await m.delete(`${dir}/sub`).catch(() => {});
      await m.delete(`${dir}/a.txt`).catch(() => {});
      await m.delete(dir).catch(() => {});
      await rm(local, { recursive: true, force: true });
    }
  });
});
