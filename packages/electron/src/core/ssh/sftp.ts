import { mkdir, open, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SFTPWrapper } from 'ssh2';

import type { Host } from './client.js';
import { SshSession } from './session.js';
import { isPermissionDenied, runSudo, sudoScript, type SudoOp, type SudoResult } from './sudo.js';

/**
 * SFTP file manager operations. Ported from
 * crates/omnyssh-core/src/ssh/sftp.rs. Each `SftpManager` owns a persistent
 * SSH+SFTP session; unlike the Rust source's background-task + `mpsc`
 * design, operations here are plain `async` methods — there's no separate
 * process boundary to bridge, so the caller (`ipc/sftp.ts`) can just
 * `await` them directly and emit the resulting IPC event itself.
 */

export interface FileEntry {
  name: string;
  path: string;
  size: number;
  isDir: boolean;
}

/** Case-insensitive, accent-sensitive name order — what lowercasing both
 *  sides and `localeCompare`-ing them gives, without two string allocations
 *  per comparison (a large directory runs hundreds of thousands of them). */
const NAME_ORDER = new Intl.Collator(undefined, { sensitivity: 'accent' });

/** Sorts entries `".."` first, then directories before files, both
 *  alphabetically case-insensitive within their group — mutates in place,
 *  mirroring the Rust `sort_by`. */
export function sortEntries(entries: FileEntry[]): void {
  entries.sort((a, b) => {
    if (a.name === '..') return -1;
    if (b.name === '..') return 1;
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return NAME_ORDER.compare(a.name, b.name);
  });
}

export function posixParent(path: string): string | undefined {
  if (path === '/') return undefined;
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  const idx = trimmed.lastIndexOf('/');
  if (idx === -1) return '';
  if (idx === 0) return '/';
  return trimmed.slice(0, idx);
}

/** Guards against path traversal (a literal `..` path component — not
 *  merely a substring) and embedded null bytes, mirroring the Rust
 *  transfer guards. Throws when either path is unsafe. `localRole` names
 *  which side of the transfer `local` is, for the error message
 *  (download's local path is the destination; upload's is the source). */
export function guardTransferPaths(local: string, remote: string, localRole: 'destination' | 'source'): void {
  const segments = local.split(/[/\\]/);
  if (segments.includes('..')) {
    throw new Error(`transfer ${localRole} path contains '..': ${local}`);
  }
  if (local.includes('\0') || remote.includes('\0')) {
    throw new Error('Path contains null bytes');
  }
}

/** Single-quotes `value` for a POSIX shell (`'` -> `'\''`). */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The remote command behind `SftpManager.copy`: a recursive copy that keeps modes and
 *  times, with `--` so a name starting with `-` isn't read as an option. */
export function copyCommand(from: string, to: string): string {
  if (from.includes('\0') || to.includes('\0')) throw new Error('Path contains null bytes');
  return `cp -Rp -- ${shellQuote(from)} ${shellQuote(to)}`;
}

/** How long a server-side copy may run before it is given up on. A copy runs on the
 *  host at disk speed, but a big folder can still take a while. */
export const COPY_TIMEOUT_MS = 6 * 60 * 60 * 1000;

/** How often a running transfer reports progress, at most. */
export const PROGRESS_INTERVAL_MS = 100;

/**
 * Rate-limits a transfer's progress callback. `fastGet`/`fastPut` report
 * every 32 KiB block — some 30 000 calls for a 1 GiB file, each otherwise an
 * IPC event and a store update in the renderer — while a progress bar needs
 * a handful a second. The first report and the completing one always pass.
 */
export function throttleProgress(
  onProgress: (done: number, total: number) => void,
  intervalMs: number = PROGRESS_INTERVAL_MS,
  now: () => number = Date.now
): (done: number, total: number) => void {
  let last: number | undefined;
  return (done, total) => {
    const t = now();
    if (last !== undefined && done < total && t - last < intervalMs) return;
    last = t;
    onProgress(done, total);
  };
}

/** What a folder download walks: one entry of a remote listing. A symlink is
 *  reported as such (SFTP lists with lstat semantics), so the walk decides
 *  whether to follow it. */
export interface RemoteListing {
  name: string;
  kind: 'dir' | 'file' | 'link' | 'other';
  size: number;
}

/** Everything a folder download fetches: the subfolders to create and the files to
 *  copy, each as path segments below the folder, plus the bytes in all. */
export interface FolderPlan {
  dirs: string[][];
  files: { rel: string[]; remote: string; size: number }[];
  total: number;
}

/** Files fetched side by side in a folder download. Each one already runs
 *  `fastGet`'s parallel reads, so a few at once is enough to keep a folder of
 *  small files from waiting out one round trip after another. */
export const FOLDER_DOWNLOAD_CONCURRENCY = 4;

/** Whether `name` (from a remote listing) can be a single file or folder name on
 *  this computer — never a way to climb out of the destination folder. */
export function isSafeLocalName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) return false;
  return platform !== 'win32' || !name.includes('\\');
}

/**
 * Walks the remote folder `root` and lists what downloading it means. Symlinks to
 * files are fetched as files (their content); symlinks to folders are left out, so
 * a link back up the tree can't make the walk run forever. Sockets, devices and the
 * like are left out too. A name this computer can't hold as a file name rejects
 * the whole plan before anything is written.
 */
export async function planFolderDownload(
  root: string,
  list: (path: string) => Promise<RemoteListing[]>,
  statLink: (path: string) => Promise<{ isDir: boolean; isFile: boolean; size: number } | undefined>,
  platform: NodeJS.Platform = process.platform
): Promise<FolderPlan> {
  const plan: FolderPlan = { dirs: [], files: [], total: 0 };
  const walk = async (remote: string, rel: string[]): Promise<void> => {
    for (const entry of await list(remote)) {
      if (entry.name === '.' || entry.name === '..') continue;
      if (!isSafeLocalName(entry.name, platform)) throw new Error(`cannot save "${entry.name}" (in ${remote}) on this computer`);
      const path = remote.endsWith('/') ? `${remote}${entry.name}` : `${remote}/${entry.name}`;
      const here = [...rel, entry.name];
      let { kind, size } = entry;
      if (kind === 'link') {
        const target = await statLink(path);
        kind = target?.isFile ? 'file' : 'other';
        size = target?.size ?? 0;
      }
      if (kind === 'dir') {
        plan.dirs.push(here);
        await walk(path, here);
      } else if (kind === 'file') {
        plan.files.push({ rel: here, remote: path, size });
        plan.total += size;
      }
    }
  };
  await walk(root, []);
  return plan;
}

export class SftpManager {
  private constructor(
    private readonly sftp: SFTPWrapper,
    private readonly sshSession: SshSession
  ) {}

  static async connect(host: Host): Promise<SftpManager> {
    const sshSession = await SshSession.shared(host);
    let sftp: SFTPWrapper;
    try {
      sftp = await sshSession.openSftp();
    } catch (e) {
      sshSession.disconnect();
      throw e;
    }
    return new SftpManager(sftp, sshSession);
  }

  /** Lists a remote directory, prepending a `".."` parent entry (omitted at
   *  `/`) and sorted `..`-first, dirs-before-files, case-insensitive. */
  async listDir(path: string): Promise<FileEntry[]> {
    const list = await new Promise<import('ssh2').FileEntryWithStats[]>((resolve, reject) => {
      this.sftp.readdir(path, (err, entries) => (err ? reject(err) : resolve(entries)));
    });

    const entries: FileEntry[] = [];
    const parent = posixParent(path);
    if (parent !== undefined) {
      entries.push({ name: '..', path: parent === '' ? '/' : parent, size: 0, isDir: true });
    }

    for (const entry of list) {
      const fullPath = path.endsWith('/') ? `${path}${entry.filename}` : `${path}/${entry.filename}`;
      entries.push({ name: entry.filename, path: fullPath, size: entry.attrs.size, isDir: entry.attrs.isDirectory() });
    }

    sortEntries(entries);
    return entries;
  }

  /** Downloads a remote file to `local`, reporting progress via `onProgress`. */
  async download(remote: string, local: string, onProgress: (done: number, total: number) => void): Promise<void> {
    guardTransferPaths(local, remote, 'destination');
    await new Promise<void>((resolve, reject) => {
      const report = throttleProgress(onProgress);
      this.sftp.fastGet(remote, local, { step: (total, _nb, fsize) => report(total, fsize) }, (err) => (err ? reject(err) : resolve()));
    });
  }

  /** Downloads the remote folder `remote` with everything below it into `local`
   *  (created if missing; files already there are overwritten, as a file download
   *  does). Progress is reported across the whole folder: the bytes of every file. */
  async downloadDir(remote: string, local: string, onProgress: (done: number, total: number) => void): Promise<void> {
    guardTransferPaths(local, remote, 'destination');
    const plan = await planFolderDownload(
      remote,
      (path) => this.listRaw(path),
      (path) =>
        new Promise((resolve) =>
          this.sftp.stat(path, (err, attrs) =>
            resolve(err ? undefined : { isDir: attrs.isDirectory(), isFile: attrs.isFile(), size: attrs.size })
          )
        )
    );
    await mkdir(local, { recursive: true });
    for (const dir of plan.dirs) await mkdir(join(local, ...dir), { recursive: true });

    const report = throttleProgress(onProgress);
    const inFlight = new Map<number, number>();
    let finished = 0;
    const emit = (): void => {
      let done = finished;
      for (const bytes of inFlight.values()) done += bytes;
      report(Math.min(done, plan.total), plan.total);
    };
    emit();

    let next = 0;
    let failed = false;
    const worker = async (): Promise<void> => {
      while (!failed && next < plan.files.length) {
        const index = next++;
        const file = plan.files[index];
        inFlight.set(index, 0);
        try {
          await new Promise<void>((resolve, reject) => {
            this.sftp.fastGet(
              file.remote,
              join(local, ...file.rel),
              {
                step: (got) => {
                  inFlight.set(index, got);
                  emit();
                }
              },
              (err) => (err ? reject(err) : resolve())
            );
          });
        } catch (err) {
          failed = true;
          throw err;
        } finally {
          inFlight.delete(index);
        }
        finished += file.size;
        emit();
      }
    };
    await Promise.all(Array.from({ length: Math.min(FOLDER_DOWNLOAD_CONCURRENCY, plan.files.length) }, worker));
  }

  /** One remote listing as the folder walk needs it — kinds by lstat, no `..`. */
  private async listRaw(path: string): Promise<RemoteListing[]> {
    const list = await new Promise<import('ssh2').FileEntryWithStats[]>((resolve, reject) => {
      this.sftp.readdir(path, (err, entries) => (err ? reject(err) : resolve(entries)));
    });
    return list.map((entry) => ({
      name: entry.filename,
      size: entry.attrs.size,
      kind: entry.attrs.isDirectory()
        ? 'dir'
        : entry.attrs.isSymbolicLink()
          ? 'link'
          : entry.attrs.isFile()
            ? 'file'
            : 'other'
    }));
  }

  /** Uploads a local file to `remote`, reporting progress via `onProgress`. */
  async upload(local: string, remote: string, onProgress: (done: number, total: number) => void): Promise<void> {
    guardTransferPaths(local, remote, 'source');
    await new Promise<void>((resolve, reject) => {
      const report = throttleProgress(onProgress);
      this.sftp.fastPut(local, remote, { step: (total, _nb, fsize) => report(total, fsize) }, (err) => (err ? reject(err) : resolve()));
    });
  }

  /** Deletes a remote file; falls back to removing an empty directory. */
  async delete(path: string): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => this.sftp.unlink(path, (err) => (err ? reject(err) : resolve())));
    } catch (unlinkErr) {
      try {
        await new Promise<void>((resolve, reject) => this.sftp.rmdir(path, (err) => (err ? reject(err) : resolve())));
      } catch (rmdirErr) {
        // A file in a folder the user can't write fails the unlink as denied, and the
        // rmdir then only as "not a directory" — report the reason that matters.
        throw isPermissionDenied(unlinkErr) && !isPermissionDenied(rmdirErr) ? unlinkErr : rmdirErr;
      }
    }
  }

  async mkdir(path: string): Promise<void> {
    await new Promise<void>((resolve, reject) => this.sftp.mkdir(path, (err) => (err ? reject(err) : resolve())));
  }

  async rename(from: string, to: string): Promise<void> {
    await new Promise<void>((resolve, reject) => this.sftp.rename(from, to, (err) => (err ? reject(err) : resolve())));
  }

  /** Copies a remote file or folder to `to` on the same host. SFTP has no copy, so this
   *  runs `cp` over the connection — the data stays on the server instead of making a
   *  round trip through this machine. Refuses to overwrite: an existing `to` would
   *  otherwise be replaced (a file) or get the copy nested inside it (a folder). */
  async copy(from: string, to: string): Promise<void> {
    const command = copyCommand(from, to);
    const exists = await new Promise<boolean>((resolve) => this.sftp.lstat(to, (err) => resolve(!err)));
    if (exists) throw new Error(`${to} already exists`);
    const result = await this.sshSession.runShell(command, COPY_TIMEOUT_MS);
    if (!result.ok) throw new Error(result.stderr?.trim() || result.error || 'copy failed');
  }

  /** Reads the first 4096 bytes of a remote file, lossily decoded as UTF-8. */
  async readPreview(path: string): Promise<string> {
    const handle = await new Promise<Buffer>((resolve, reject) => this.sftp.open(path, 'r', (err, h) => (err ? reject(err) : resolve(h))));
    try {
      const buf = Buffer.alloc(4096);
      const n = await new Promise<number>((resolve, reject) =>
        this.sftp.read(handle, buf, 0, buf.length, 0, (err, bytesRead) => (err ? reject(err) : resolve(bytesRead)))
      );
      return buf.subarray(0, n).toString('utf-8');
    } finally {
      this.sftp.close(handle, () => {});
    }
  }

  /** Reads a remote file in full, decoded as UTF-8 — for the file editor
   *  (unlike `readPreview`, which is deliberately truncated). The editor
   *  gates this behind an extension allowlist + size cap (`fileEdit.ts`), so
   *  by the time this runs the caller has already decided the file is worth
   *  loading whole. */
  async readFile(path: string): Promise<string> {
    const buf = await new Promise<Buffer>((resolve, reject) =>
      this.sftp.readFile(path, (err, data) => (err ? reject(err) : resolve(data)))
    );
    return buf.toString('utf-8');
  }

  /** Overwrites a remote file's full content. */
  async writeFile(path: string, content: string): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.sftp.writeFile(path, Buffer.from(content, 'utf-8'), (err) => (err ? reject(err) : resolve()))
    );
  }

  /** Runs `op` again as root through `sudo` over an exec channel, after SFTP refused
   *  it as the user (see sudo.ts). `password` goes to sudo's stdin; without one,
   *  `sudo -n` is tried. An upload or editor save is staged first to a private temp
   *  file (`mktemp`, as the user), then copied into place by root and removed. */
  async sudo(op: SudoOp, password: string | undefined): Promise<SudoResult> {
    let staged: string | undefined;
    try {
      if (op.kind === 'upload' || op.kind === 'write') {
        staged = (await this.sshSession.runCommandChecked('mktemp')).trim();
        if (!staged.startsWith('/')) throw new Error('could not create a temp file on the host');
        if (op.kind === 'upload') {
          guardTransferPaths(op.local, op.remote, 'source');
          const target = staged;
          await new Promise<void>((resolve, reject) => this.sftp.fastPut(op.local, target, (err) => (err ? reject(err) : resolve())));
        } else {
          await this.writeFile(staged, op.content);
        }
      }
      const { script, args } = sudoScript(op, staged);
      return await runSudo(this.sshSession, script, args, password, COPY_TIMEOUT_MS);
    } catch (err) {
      return { ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err) };
    } finally {
      if (staged !== undefined) {
        const tmp = staged;
        this.sftp.unlink(tmp, () => {});
      }
    }
  }

  /** Closes the SFTP channel and gives the connection back — which stays up
   *  while a terminal or the poller still uses it. */
  disconnect(): void {
    this.sftp.end();
    this.sshSession.disconnect();
  }
}

// ---------------------------------------------------------------------------
// Local filesystem helpers
// ---------------------------------------------------------------------------

function localParent(path: string): string | undefined {
  const parent = dirname(path);
  return parent === path ? undefined : parent;
}

/** Lists a local directory, sorted the same way as `listDir` (dirs-first,
 *  case-insensitive), with a `".."` parent entry (omitted at the filesystem root). */
export async function listLocalDir(path: string): Promise<FileEntry[]> {
  const dirents = await readdir(path, { withFileTypes: true });

  const entries: FileEntry[] = [];
  const parent = localParent(path);
  if (parent !== undefined) {
    entries.push({ name: '..', path: parent, size: 0, isDir: true });
  }

  // The sizes are stat'ed side by side rather than one after another: a
  // directory of thousands of files otherwise waits out thousands of
  // sequential filesystem round trips (slow on network drives especially).
  const listed = await Promise.all(
    dirents.map(async (dirent): Promise<FileEntry> => {
      const entryPath = joinNative(path, dirent.name);
      const isDir = dirent.isDirectory();
      let size = 0;
      if (!isDir) {
        try {
          size = (await stat(entryPath)).size;
        } catch {
          // Unreadable entry (permission, broken symlink target, race) — 0 is
          // the same "unknown" the Rust source falls back to.
        }
      }
      return { name: dirent.name, path: entryPath, size, isDir };
    })
  );
  entries.push(...listed);

  sortEntries(entries);
  return entries;
}

function joinNative(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** Reads up to 4096 bytes from a local file as UTF-8 (lossy). */
export async function previewLocalFile(path: string): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString('utf-8');
  } finally {
    await handle.close();
  }
}

/** Reads a local file in full, decoded as UTF-8 — for the file editor. */
export async function readLocalFile(path: string): Promise<string> {
  const handle = await open(path, 'r');
  try {
    return await handle.readFile({ encoding: 'utf-8' });
  } finally {
    await handle.close();
  }
}

/** Overwrites a local file's full content. */
export async function writeLocalFile(path: string, content: string): Promise<void> {
  const handle = await open(path, 'w');
  try {
    await handle.writeFile(content, 'utf-8');
  } finally {
    await handle.close();
  }
}
