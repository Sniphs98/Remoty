import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SftpManager } from './sftp.js';
import { isCanceled } from './sftpTransfer.js';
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

  it('uploads a whole folder, nested folders and all, into an existing one too', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const local = await mkdtemp(join(tmpdir(), 'remoty-up-'));
    const dir = `/home/remoty/it-up-${Date.now()}`;
    try {
      await mkdir(join(local, 'src', 'sub', 'empty'), { recursive: true });
      await writeFile(join(local, 'src', 'a.txt'), 'alpha');
      await writeFile(join(local, 'src', 'sub', 'b.txt'), 'bravo!');
      expect(await SftpManager.isLocalDir(join(local, 'src'))).toBe(true);

      const reports: Array<[number, number]> = [];
      await m.uploadDir(join(local, 'src'), dir, (done, total) => reports.push([done, total]));
      expect(await m.readFile(`${dir}/a.txt`)).toBe('alpha');
      expect(await m.readFile(`${dir}/sub/b.txt`)).toBe('bravo!');
      expect((await m.listDir(`${dir}/sub/empty`)).map((e) => e.name)).toEqual(['..']);
      expect(reports.at(-1)).toEqual([11, 11]);

      // Again, into the folder that is now there: merged, overwritten in place.
      await writeFile(join(local, 'src', 'a.txt'), 'alpha 2');
      await m.uploadDir(join(local, 'src'), dir, () => {});
      expect(await m.readFile(`${dir}/a.txt`)).toBe('alpha 2');
    } finally {
      await m.delete(dir).catch(() => {});
      await rm(local, { recursive: true, force: true });
    }
  });

  it('deletes a folder with everything in it', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const dir = `/home/remoty/it-del-${Date.now()}`;
    await m.mkdir(dir);
    await m.mkdir(`${dir}/a`);
    await m.mkdir(`${dir}/a/b`);
    await m.writeFile(`${dir}/a/b/c.txt`, 'c');
    await m.writeFile(`${dir}/top.txt`, 't');
    await m.delete(dir);
    expect((await m.listDir('/home/remoty')).map((e) => e.name)).not.toContain(dir.split('/').pop());
    await expect(m.delete('/')).rejects.toThrow(/refusing/);
  });

  it('creates an empty file (never over one), sets modes, and lists mode, time and owner', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const dir = `/home/remoty/it-new-${Date.now()}`;
    await m.mkdir(dir);
    try {
      await m.createFile(`${dir}/new.txt`);
      await expect(m.createFile(`${dir}/new.txt`)).rejects.toThrow();
      await m.chmod(`${dir}/new.txt`, 0o640);
      const entry = (await m.listDir(dir)).find((e) => e.name === 'new.txt');
      expect(entry).toMatchObject({ size: 0, isDir: false, mode: 0o640, owner: 'remoty' });
      expect(Math.abs((entry?.mtime ?? 0) - Date.now())).toBeLessThan(5 * 60_000);
    } finally {
      await m.delete(dir).catch(() => {});
    }
  });

  it('packs into a tar.gz and unpacks it into a new folder', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const dir = `/home/remoty/it-tar-${Date.now()}`;
    await m.mkdir(dir);
    try {
      await m.mkdir(`${dir}/site`);
      await m.writeFile(`${dir}/site/index.html`, '<h1>hi</h1>');
      await m.writeFile(`${dir}/-odd name.txt`, 'odd');
      await m.compress(dir, ['site', '-odd name.txt'], `${dir}/bundle.tar.gz`);
      await expect(m.compress(dir, ['site'], `${dir}/bundle.tar.gz`)).rejects.toThrow(/already exists/);
      await m.extract(`${dir}/bundle.tar.gz`, `${dir}/bundle`);
      expect(await m.readFile(`${dir}/bundle/site/index.html`)).toBe('<h1>hi</h1>');
      expect(await m.readFile(`${dir}/bundle/-odd name.txt`)).toBe('odd');
      await expect(m.extract(`${dir}/bundle.tar.gz`, `${dir}/bundle`)).rejects.toThrow(/already exists/);
    } finally {
      await m.delete(dir).catch(() => {});
    }
  });

  it('stops a download part way when canceled and removes the partial file', async () => {
    manager = await SftpManager.connect(testTargetHost());
    const m = manager;
    const local = await mkdtemp(join(tmpdir(), 'remoty-cancel-'));
    const dir = `/home/remoty/it-cancel-${Date.now()}`;
    await m.mkdir(dir);
    try {
      await writeFile(join(local, 'big.bin'), Buffer.alloc(32 * 1024 * 1024, 7));
      await m.upload(join(local, 'big.bin'), `${dir}/big.bin`, () => {});
      const controller = new AbortController();
      let seen = 0;
      const run = m.download(`${dir}/big.bin`, join(local, 'back.bin'), (done) => {
        seen = done;
        if (done > 0) controller.abort();
      }, controller.signal);
      const err = await run.then(() => undefined, (e: unknown) => e);
      expect(isCanceled(err)).toBe(true);
      expect(seen).toBeLessThan(32 * 1024 * 1024);
      await expect(stat(join(local, 'back.bin'))).rejects.toThrow();

      // The session is still usable afterwards.
      expect((await m.listDir(dir)).map((e) => e.name)).toContain('big.bin');
    } finally {
      await m.delete(dir).catch(() => {});
      await rm(local, { recursive: true, force: true });
    }
  });
});
