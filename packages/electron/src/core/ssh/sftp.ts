import { lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SFTPWrapper } from 'ssh2';

import type { Host } from './client.js';
import { SshSession } from './session.js';
import { isPermissionDenied, runSudo, sudoScript, type SudoOp, type SudoResult } from './sudo.js';
import {
  fastGet,
  fastPut,
  isCanceled,
  planLocalFolder,
  runFolderTransfer,
  throttleProgress,
  type FolderPlan,
  type PlannedFile
} from './sftpTransfer.js';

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
  /** Last modified, in ms since the epoch. */
  mtime?: number;
  /** Permission bits (`mode & 0o7777`). */
  mode?: number;
  /** The owning user's name (or uid, where the server gives no name). Remote only. */
  owner?: string;
}

/** The owner column of an `ls -l`-style SFTP long name ("-rw-r--r-- 1 alice staff …"),
 *  which is the only place SFTP v3 carries a user name; undefined when it doesn't
 *  look like one. */
export function ownerFromLongname(longname: string | undefined): string | undefined {
  const fields = longname?.trim().split(/\s+/) ?? [];
  return fields.length >= 8 && /^[-dlbcps]/.test(fields[0]) ? fields[2] : undefined;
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

export { PROGRESS_INTERVAL_MS, throttleProgress } from './sftpTransfer.js';

/** What a folder download walks: one entry of a remote listing. A symlink is
 *  reported as such (SFTP lists with lstat semantics), so the walk decides
 *  whether to follow it. */
export interface RemoteListing {
  name: string;
  kind: 'dir' | 'file' | 'link' | 'other';
  size: number;
}

/** A remote file of a folder download, with its path on the server. */
export interface RemotePlannedFile extends PlannedFile {
  remote: string;
}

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
): Promise<FolderPlan<RemotePlannedFile>> {
  const plan: FolderPlan<RemotePlannedFile> = { dirs: [], files: [], total: 0 };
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

/** Remote deletes run side by side within one folder. */
const DELETE_CONCURRENCY = 8;

function isRootPath(path: string): boolean {
  return path.replace(/\/+$/, '') === '';
}

/** The remote command behind `SftpManager.compress`: a gzipped tar of `names`, taken
 *  from inside `dir` so the archive holds them by name, not by full path. */
export function compressCommand(dir: string, names: string[], archive: string): string {
  if (names.length === 0) throw new Error('nothing to compress');
  for (const value of [dir, archive, ...names]) {
    if (value.includes('\0')) throw new Error('Path contains null bytes');
  }
  if (names.some((n) => n === '' || n === '.' || n === '..' || n.includes('/'))) throw new Error('compress takes names in one folder');
  return `cd -- ${shellQuote(dir)} && tar -czf ${shellQuote(archive)} -- ${names.map(shellQuote).join(' ')}`;
}

/** The archive types "Extract here" handles, by file name ending. */
const ARCHIVE_SUFFIXES = ['.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.tar.zst', '.tar', '.zip'];

/** The archive suffix of `name` (lower case), if it is one "Extract here" handles. */
export function archiveSuffix(name: string): string | undefined {
  const lower = name.toLowerCase();
  return ARCHIVE_SUFFIXES.find((suffix) => lower.endsWith(suffix) && lower.length > suffix.length);
}

/** The remote command behind `SftpManager.extract`: makes `dest` (which must not exist
 *  yet) and unpacks into it — `unzip` for a .zip, `tar` (which detects the compression)
 *  for the rest. Both paths are absolute, so neither can read as an option. */
export function extractCommand(archive: string, dest: string): string {
  if (archive.includes('\0') || dest.includes('\0')) throw new Error('Path contains null bytes');
  if (!archive.startsWith('/') || !dest.startsWith('/')) throw new Error('extract needs absolute paths');
  const suffix = archiveSuffix(archive);
  if (!suffix) throw new Error(`not an archive: ${archive}`);
  const unpack =
    suffix === '.zip'
      ? `unzip -q ${shellQuote(archive)} -d ${shellQuote(dest)}`
      : `tar -xf ${shellQuote(archive)} -C ${shellQuote(dest)}`;
  return `mkdir -- ${shellQuote(dest)} && ${unpack}`;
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
      entries.push({
        name: entry.filename,
        path: fullPath,
        size: entry.attrs.size,
        isDir: entry.attrs.isDirectory(),
        mtime: entry.attrs.mtime * 1000,
        mode: entry.attrs.mode & 0o7777,
        owner: ownerFromLongname(entry.longname) ?? String(entry.attrs.uid)
      });
    }

    sortEntries(entries);
    return entries;
  }

  /** Downloads a remote file to `local`, reporting progress via `onProgress`. Stopped
   *  through `signal`, it rejects with `TransferCanceled` and removes the part written. */
  async download(
    remote: string,
    local: string,
    onProgress: (done: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    guardTransferPaths(local, remote, 'destination');
    try {
      await fastGet(this.sftp, remote, local, throttleProgress(onProgress), signal);
    } catch (err) {
      if (isCanceled(err)) await rm(local, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** Downloads the remote folder `remote` with everything below it into `local`
   *  (created if missing; files already there are overwritten, as a file download
   *  does). Progress is reported across the whole folder: the bytes of every file.
   *  Stopped through `signal`, the files already fetched stay; the one in flight is
   *  removed. */
  async downloadDir(
    remote: string,
    local: string,
    onProgress: (done: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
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
    await runFolderTransfer(
      plan,
      async (file, step) => {
        const dest = join(local, ...file.rel);
        try {
          await fastGet(this.sftp, file.remote, dest, (done) => step(done), signal);
        } catch (err) {
          if (isCanceled(err)) await rm(dest, { force: true }).catch(() => {});
          throw err;
        }
      },
      onProgress,
      signal
    );
  }

  /** One remote listing as a folder walk needs it — kinds by lstat. */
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

  /** Uploads a local file to `remote`, reporting progress via `onProgress`. Stopped
   *  through `signal`, it rejects with `TransferCanceled` and removes the part written. */
  async upload(
    local: string,
    remote: string,
    onProgress: (done: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    guardTransferPaths(local, remote, 'source');
    try {
      await fastPut(this.sftp, local, remote, throttleProgress(onProgress), signal);
    } catch (err) {
      if (isCanceled(err)) await this.unlinkQuietly(remote);
      throw err;
    }
  }

  /** Uploads the local folder `local` with everything below it to `remote` (created if
   *  missing, merged into if it is there; files already there are overwritten, as a
   *  file upload does). Progress across the whole folder, as for `downloadDir`. */
  async uploadDir(
    local: string,
    remote: string,
    onProgress: (done: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    guardTransferPaths(local, remote, 'source');
    const plan = await planLocalFolder(local);
    const remoteOf = (rel: string[]): string => [remote.replace(/\/+$/, ''), ...rel].join('/');
    await this.ensureDir(remote);
    for (const dir of plan.dirs) await this.ensureDir(remoteOf(dir));
    await runFolderTransfer(
      plan,
      async (file, step) => {
        const dest = remoteOf(file.rel);
        try {
          await fastPut(this.sftp, file.local, dest, (done) => step(done), signal);
        } catch (err) {
          if (isCanceled(err)) await this.unlinkQuietly(dest);
          throw err;
        }
      },
      onProgress,
      signal
    );
  }

  /** Whether `path` on this computer is a folder (a dropped path can be either). */
  static async isLocalDir(path: string): Promise<boolean> {
    return (await stat(path)).isDirectory();
  }

  /** Creates the remote folder `path` unless it is already there. */
  private async ensureDir(path: string): Promise<void> {
    try {
      await this.mkdir(path);
    } catch (err) {
      const isDir = await new Promise<boolean>((resolve) => this.sftp.stat(path, (e, attrs) => resolve(!e && attrs.isDirectory())));
      if (!isDir) throw err;
    }
  }

  private unlinkQuietly(path: string): Promise<void> {
    return new Promise((resolve) => this.sftp.unlink(path, () => resolve()));
  }

  /** Deletes a remote file, or a folder with everything in it. A symlink is removed
   *  itself, never what it points to. Refuses `/`. */
  async delete(path: string): Promise<void> {
    if (isRootPath(path)) throw new Error('refusing to delete /');
    const attrs = await new Promise<import('ssh2').Stats>((resolve, reject) =>
      this.sftp.lstat(path, (err, a) => (err ? reject(err) : resolve(a)))
    );
    if (!attrs.isDirectory()) {
      await new Promise<void>((resolve, reject) => this.sftp.unlink(path, (err) => (err ? reject(err) : resolve())));
      return;
    }
    const children = (await this.listRaw(path)).filter((e) => e.name !== '.' && e.name !== '..');
    // A few at a time: a folder of thousands of files otherwise waits out thousands of
    // round trips one after another.
    for (let i = 0; i < children.length; i += DELETE_CONCURRENCY) {
      await Promise.all(
        children.slice(i, i + DELETE_CONCURRENCY).map((child) => this.delete(path.endsWith('/') ? `${path}${child.name}` : `${path}/${child.name}`))
      );
    }
    await new Promise<void>((resolve, reject) => this.sftp.rmdir(path, (err) => (err ? reject(err) : resolve())));
  }

  /** Creates an empty remote file; refuses one that is already there. */
  async createFile(path: string): Promise<void> {
    const handle = await new Promise<Buffer>((resolve, reject) =>
      this.sftp.open(path, 'wx', (err, h) => (err ? reject(err) : resolve(h)))
    );
    await new Promise<void>((resolve) => this.sftp.close(handle, () => resolve()));
  }

  /** Sets a remote file's or folder's permission bits (`mode`, e.g. 0o755). */
  async chmod(path: string, mode: number): Promise<void> {
    if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new Error(`invalid mode ${mode}`);
    await new Promise<void>((resolve, reject) => this.sftp.chmod(path, mode, (err) => (err ? reject(err) : resolve())));
  }

  /** Packs `names` (entries of the remote folder `dir`) into the new archive `archive`
   *  with `tar` on the host. Refuses to overwrite. */
  async compress(dir: string, names: string[], archive: string): Promise<void> {
    const command = compressCommand(dir, names, archive);
    if (await this.exists(archive)) throw new Error(`${archive} already exists`);
    const result = await this.sshSession.runShell(command, COPY_TIMEOUT_MS);
    if (!result.ok) throw new Error(result.stderr?.trim() || result.error || 'compress failed');
  }

  /** Unpacks the remote archive `archive` into the new folder `dest` on the host —
   *  never over what is already there. */
  async extract(archive: string, dest: string): Promise<void> {
    const command = extractCommand(archive, dest);
    if (await this.exists(dest)) throw new Error(`${dest} already exists`);
    const result = await this.sshSession.runShell(command, COPY_TIMEOUT_MS);
    if (!result.ok) throw new Error(result.stderr?.trim() || result.error || 'extract failed');
  }

  private exists(path: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => this.sftp.lstat(path, (err) => resolve(!err)));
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
    if (await this.exists(to)) throw new Error(`${to} already exists`);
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
      let mtime: number | undefined;
      let mode: number | undefined;
      try {
        const info = await stat(entryPath);
        if (!isDir) size = info.size;
        mtime = info.mtimeMs;
        mode = info.mode & 0o7777;
      } catch {
        // Unreadable entry (permission, broken symlink target, race) — 0 is
        // the same "unknown" the Rust source falls back to.
      }
      return { name: dirent.name, path: entryPath, size, isDir, mtime, mode };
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

/** Renames a local file or folder; refuses to replace one already at `to` (a plain
 *  rename would, silently, for a file). */
export async function renameLocal(from: string, to: string): Promise<void> {
  const taken = await lstat(to).then(
    () => true,
    () => false
  );
  if (taken) throw new Error(`${to} already exists`);
  await rename(from, to);
}
