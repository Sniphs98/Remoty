import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SFTPWrapper } from 'ssh2';


/**
 * What lets an SFTP transfer be stopped part way, and what a folder transfer runs on.
 *
 * `fastGet`/`fastPut` (ssh2's parallel chunked copy) have no way to be stopped once
 * started. They only ever call `open`/`fstat`/`stat`/`read`/`write`/`close`/`fchmod`/
 * `chmod` on the SFTP side, so `cancelableSftp` hands them an object with exactly
 * those methods, each passed through to the real channel — except that once the signal
 * fires, the next `read` or `write` fails instead. ssh2 then closes both handles and
 * calls back with that error, the same as for any failed transfer.
 */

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

/** The error a stopped transfer ends with. */
export class TransferCanceled extends Error {
  readonly canceled = true;
  constructor() {
    super('Canceled');
  }
}

export function isCanceled(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { canceled?: unknown }).canceled === true;
}

type Cb = (err: Error | null | undefined, ...rest: unknown[]) => void;

/** `sftp` with reads and writes that fail once `signal` has fired (see above). */
export function cancelableSftp(sftp: SFTPWrapper, signal: AbortSignal | undefined): SFTPWrapper {
  if (!signal) return sftp;
  const s = sftp as unknown as Record<string, (...args: unknown[]) => unknown>;
  const pass = (name: string) => (...args: unknown[]) => s[name].apply(sftp, args);
  const guarded =
    (name: string) =>
    (...args: unknown[]): unknown => {
      if (signal.aborted) {
        const cb = args[args.length - 1] as Cb;
        queueMicrotask(() => cb(new TransferCanceled()));
        return undefined;
      }
      return s[name].apply(sftp, args);
    };
  const wrapper = {
    server: false,
    get outgoing() {
      return (sftp as unknown as { outgoing: unknown }).outgoing;
    },
    open: pass('open'),
    fstat: pass('fstat'),
    stat: pass('stat'),
    close: pass('close'),
    fchmod: pass('fchmod'),
    chmod: pass('chmod'),
    read: guarded('read'),
    write: guarded('write')
  };
  return wrapper as unknown as SFTPWrapper;
}

/** `fastGet` that stops when `signal` fires. */
export function fastGet(
  sftp: SFTPWrapper,
  remote: string,
  local: string,
  step: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return Promise.reject(new TransferCanceled());
  return new Promise((resolve, reject) => {
    const target = cancelableSftp(sftp, signal);
    const opts = { step: (got: number, _nb: number, size: number) => step(got, size) };
    (sftp.fastGet as (...args: unknown[]) => void).call(target, remote, local, opts, (err: Error | null | undefined) => (err ? reject(err) : resolve()));
  });
}

/** `fastPut` that stops when `signal` fires. */
export function fastPut(
  sftp: SFTPWrapper,
  local: string,
  remote: string,
  step: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return Promise.reject(new TransferCanceled());
  return new Promise((resolve, reject) => {
    const target = cancelableSftp(sftp, signal);
    const opts = { step: (got: number, _nb: number, size: number) => step(got, size) };
    (sftp.fastPut as (...args: unknown[]) => void).call(target, local, remote, opts, (err: Error | null | undefined) => (err ? reject(err) : resolve()));
  });
}

/** One file of a folder transfer: its path segments below the folder, and its size. */
export interface PlannedFile {
  rel: string[];
  size: number;
}

/** Everything a folder transfer copies: the subfolders to create and the files to
 *  copy, each as path segments below the folder, plus the bytes in all. */
export interface FolderPlan<F extends PlannedFile = PlannedFile> {
  dirs: string[][];
  files: F[];
  total: number;
}

/** Files copied side by side in a folder transfer. Each one already runs
 *  `fastGet`/`fastPut`'s parallel chunks, so a few at once is enough to keep a folder
 *  of small files from waiting out one round trip after another. */
export const FOLDER_TRANSFER_CONCURRENCY = 4;

/**
 * Copies `plan.files` with `copy`, a few at a time, reporting progress across the whole
 * plan. Stops starting new files at the first failure or when `signal` fires, and
 * rejects with that failure (or `TransferCanceled`).
 */
export async function runFolderTransfer<F extends PlannedFile>(
  plan: FolderPlan<F>,
  copy: (file: F, step: (done: number) => void) => Promise<void>,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
  concurrency: number = FOLDER_TRANSFER_CONCURRENCY
): Promise<void> {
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
      if (signal?.aborted) throw new TransferCanceled();
      const index = next++;
      const file = plan.files[index];
      inFlight.set(index, 0);
      try {
        await copy(file, (got) => {
          inFlight.set(index, got);
          emit();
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
  await Promise.all(Array.from({ length: Math.min(concurrency, plan.files.length) }, worker));
  if (signal?.aborted) throw new TransferCanceled();
}

/** A local file of a folder upload, with its path on this computer. */
export interface LocalPlannedFile extends PlannedFile {
  local: string;
}

/** Whether `name` (from a local listing) can be one file or folder name on the
 *  server — never a way to climb out of the destination folder. */
export function isSafeRemoteName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0');
}

/**
 * Walks the local folder `root` and lists what uploading it means. Symlinks to files
 * are uploaded as files (their content); symlinks to folders are left out, so a link
 * back up the tree can't make the walk run forever. A name the server can't hold
 * rejects the plan before anything is written.
 */
export async function planLocalFolder(root: string): Promise<FolderPlan<LocalPlannedFile>> {
  const plan: FolderPlan<LocalPlannedFile> = { dirs: [], files: [], total: 0 };
  const walk = async (dir: string, rel: string[]): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (!isSafeRemoteName(entry.name)) throw new Error(`cannot upload "${entry.name}" (in ${dir})`);
      const path = join(dir, entry.name);
      const here = [...rel, entry.name];
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      let size = 0;
      if (entry.isSymbolicLink()) {
        const target = await stat(path).catch(() => undefined);
        isDir = false;
        isFile = target?.isFile() ?? false;
      }
      if (isDir) {
        plan.dirs.push(here);
        await walk(path, here);
      } else if (isFile) {
        size = (await stat(path)).size;
        plan.files.push({ rel: here, size, local: path });
        plan.total += size;
      }
    }
  };
  await walk(root, []);
  return plan;
}
