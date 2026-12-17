import { writable } from 'svelte/store';
import type { FileEntryDto, SudoOpDto, TransferProgressDto } from '$lib/bindings';

// Per-session SFTP state for the dual-pane browser (tech-gui.md §3.2, §3.5), keyed by
// the backend public session id — the same id the `sftp-*` events carry, so the router
// routes each event to the right tab. Navigation/marking/transfer logic lives here as
// pure reducers so it is unit-testable; `SftpView.svelte` is a thin view + dispatcher.

export type PaneSide = 'local' | 'remote';
type SftpStatus = 'connecting' | 'connected' | 'failed';
type OpKind = 'upload' | 'download' | 'mkdir' | 'mkfile' | 'rename' | 'copy' | 'delete' | 'chmod' | 'compress' | 'extract';

/** One side's browsing state: current directory, its entries, and the marked set. */
export interface Pane {
  path: string;
  entries: FileEntryDto[];
  loading: boolean;
  /** Marked entry paths — the batch transfer/delete targets. */
  marked: Set<string>;
  /** The last entry a plain or ctrl-click landed on — a shift-click range runs from
   *  here to the newly clicked entry, mirroring the OS file manager convention. */
  anchor?: string;
  error?: string;
}

/** A transfer in flight, reporting progress. Several run at once within a batch. */
export interface Transfer {
  /** The op it belongs to (`PendingOp.id`). */
  opId: number;
  kind: 'upload' | 'download';
  name: string;
  done: number;
  total: number;
}

/** A file preview (a remote `file-preview` event, or a local read) shown in a modal. */
interface Preview {
  path: string;
  content: string;
}

// A mutating op sent to the backend and awaiting its `sftp-op-done`. Ops of one batch
// run side by side (see sftpQueue.ts), so their events arrive in any order: each carries
// the `id` its command was sent with, and that — never arrival order — ties it back to
// its op. `refresh` is the pane whose listing the op invalidates; `batch` and `key` are
// the scheduling facts sftpQueue.ts needs about ops already running.
export interface PendingOp {
  id: number;
  kind: OpKind;
  name?: string;
  /** `both` for a move between the two panes' folders on one host. */
  refresh: PaneSide | 'both';
  /** Ops enqueued by one user action share a batch; batches run one after another. */
  batch: number;
  /** What the op writes to (see `opKey`); two ops on the same key never overlap. */
  key: string;
  /** The same action as a sudo retry, offered when the server refuses it for lack of
   *  rights. Unset for an op sudo can't redo (a download). */
  sudo?: SudoOpDto;
}

/** An op the server refused for lack of rights, waiting in the "Permission denied"
 *  dialog to be retried with sudo (or dropped). */
export interface DeniedOp {
  opId: number;
  kind: OpKind;
  name?: string;
  sudo: SudoOpDto;
  refresh: PaneSide | 'both';
  error: string;
}

export interface SftpSession {
  hostName: string;
  status: SftpStatus;
  local: Pane;
  remote: Pane;
  pending: PendingOp[];
  /** Transfers in flight, in the order they started. */
  transfers: Transfer[];
  preview?: Preview;
  /** The last operation error, surfaced in the UI until the next successful action. */
  error?: string;
  /** Ops refused for lack of rights that sudo could redo — the dialog's list. */
  denied: DeniedOp[];
  /** Pane(s) to re-list once `pending` drains (a mutation changed the FS); the
   *  component performs the listing and clears this. */
  refresh?: PaneSide | 'both';
}

function emptyPane(): Pane {
  return { path: '', entries: [], loading: true, marked: new Set() };
}

/** A fresh session in the connecting state, both panes empty. */
export function newSession(hostName: string): SftpSession {
  return {
    hostName,
    status: 'connecting',
    local: emptyPane(),
    remote: emptyPane(),
    pending: [],
    transfers: [],
    denied: []
  };
}

/** A directory listing landed for a pane: replace entries at `path`, clear marks. */
export function applyListing(pane: Pane, path: string, entries: FileEntryDto[]): Pane {
  return { ...pane, path, entries, loading: false, marked: new Set(), anchor: undefined, error: undefined };
}

/** Toggle an entry's marked state (the batch transfer/delete set) — the checkbox's
 *  behaviour, and a ctrl/cmd-click's. Also becomes the new shift-click anchor, mirroring
 *  the OS convention that the most recently touched entry anchors the next range. */
export function toggleMark(pane: Pane, path: string): Pane {
  const marked = new Set(pane.marked);
  if (marked.has(path)) marked.delete(path);
  else marked.add(path);
  return { ...pane, marked, anchor: path };
}

/** A plain click: replace the whole selection with just this entry, and anchor here. */
export function selectOnly(pane: Pane, path: string): Pane {
  return { ...pane, marked: new Set([path]), anchor: path };
}

/** A shift-click: select the contiguous run between the anchor and `path` (inclusive),
 *  in listing order — replacing, not extending, the prior selection, same as Explorer/
 *  Finder. Falls back to a plain select when there's no anchor yet (first click). */
export function selectRange(pane: Pane, path: string, shown?: string[]): Pane {
  // `shown`: the paths in the order the pane shows them (sorted, filtered) — a range
  // runs over what is on screen, not over the listing as it came.
  const listed = new Set(pane.entries.filter((e) => e.name !== '..').map((e) => e.path));
  const order = (shown ?? pane.entries.map((e) => e.path)).filter((p) => listed.has(p));
  const anchor = pane.anchor !== undefined && order.includes(pane.anchor) ? pane.anchor : path;
  const from = order.indexOf(anchor);
  const to = order.indexOf(path);
  if (from === -1 || to === -1) return selectOnly(pane, path);
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  return { ...pane, marked: new Set(order.slice(lo, hi + 1)), anchor };
}

/** Clicking empty space deselects everything, same as the OS file managers. */
export function clearMarks(pane: Pane): Pane {
  return pane.marked.size === 0 ? pane : { ...pane, marked: new Set() };
}

/** The marked entries in listing order — the stable sequence a batch transfer follows. */
export function markedEntries(pane: Pane): FileEntryDto[] {
  return pane.entries.filter((e) => pane.marked.has(e.path));
}

/** Human-readable byte size for a listing row or a transfer bar. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Widen the pending refresh target: two different sides collapse to `both`. */
export function mergeRefresh(
  current: PaneSide | 'both' | undefined,
  next: PaneSide | 'both'
): PaneSide | 'both' {
  if (!current || current === next) return next;
  return 'both';
}

/** The pending op an event belongs to: the one with its `opId`. An event without one
 *  (not sent by this app's backend) falls back to the oldest pending op. */
function pendingIndex(session: SftpSession, opId: number | undefined): number {
  if (opId == null) return session.pending.length > 0 ? 0 : -1;
  return session.pending.findIndex((op) => op.id === opId);
}

/** Fold a `transfer-progress` tick into the transfer of the op it names. A tick for an
 *  op that already finished (or isn't a transfer) is dropped. */
export function applyProgress(session: SftpSession, p: TransferProgressDto): SftpSession {
  const op = session.pending[pendingIndex(session, p.opId ?? undefined)];
  if (!op || (op.kind !== 'upload' && op.kind !== 'download')) return session;
  const next: Transfer = { opId: op.id, kind: op.kind, name: op.name ?? '', done: p.done, total: p.total };
  const at = session.transfers.findIndex((t) => t.opId === op.id);
  const transfers =
    at === -1 ? [...session.transfers, next] : session.transfers.map((t, i) => (i === at ? next : t));
  return { ...session, transfers };
}

/** Fold an `sftp-op-done` in: drop the op it names from `pending` (and its transfer
 *  bar), record the pane it invalidated, and surface any error. A refusal for lack of
 *  rights (`denied`) that sudo can redo goes to `denied` for the dialog instead; a
 *  transfer the user stopped (`canceled`) is no error at all. */
export function applyOpDone(
  session: SftpSession,
  ok: boolean,
  error?: string,
  opId?: number,
  denied = false,
  canceled = false
): SftpSession {
  const at = pendingIndex(session, opId);
  if (at === -1) return session;
  const done = session.pending[at];
  if (!ok && denied && done.sudo) {
    return {
      ...session,
      pending: session.pending.filter((_, i) => i !== at),
      refresh: mergeRefresh(session.refresh, done.refresh),
      transfers: session.transfers.filter((t) => t.opId !== done.id),
      denied: [
        ...session.denied,
        { opId: done.id, kind: done.kind, name: done.name, sudo: done.sudo, refresh: done.refresh, error: error ?? 'Permission denied' }
      ]
    };
  }
  return {
    ...session,
    pending: session.pending.filter((_, i) => i !== at),
    refresh: mergeRefresh(session.refresh, done.refresh),
    // A later op's success must NOT wipe an earlier op's failure in the same batch — that
    // silently masks e.g. a non-empty-folder delete beside a deleted sibling. The error
    // persists until the next batch clears it (`clearError`, called on enqueue).
    error: ok || canceled ? session.error : (error ?? 'Operation failed'),
    transfers: session.transfers.filter((t) => t.opId !== done.id)
  };
}

function createSftp() {
  const { subscribe, update } = writable<Map<number, SftpSession>>(new Map());

  /** Apply `fn` to one session, no-op if the id is unknown (a closed tab). */
  function mut(id: number, fn: (s: SftpSession) => SftpSession): void {
    update((m) => {
      const session = m.get(id);
      if (!session) return m;
      const next = new Map(m);
      next.set(id, fn(session));
      return next;
    });
  }

  return {
    subscribe,
    /** Register a freshly opened session (called once `sftp_open` resolves). */
    open(id: number, hostName: string): void {
      update((m) => new Map(m).set(id, newSession(hostName)));
    },
    setStatus(id: number, status: SftpStatus): void {
      mut(id, (s) => ({ ...s, status }));
    },
    /** Mark a pane as loading before a listing request goes out. */
    beginLoading(id: number, side: PaneSide): void {
      mut(id, (s) => ({ ...s, [side]: { ...s[side], loading: true } }));
    },
    listing(id: number, side: PaneSide, path: string, entries: FileEntryDto[]): void {
      mut(id, (s) => ({ ...s, [side]: applyListing(s[side], path, entries) }));
    },
    paneError(id: number, side: PaneSide, error: string): void {
      mut(id, (s) => ({ ...s, [side]: { ...s[side], loading: false, error } }));
    },
    toggleMark(id: number, side: PaneSide, path: string): void {
      mut(id, (s) => ({ ...s, [side]: toggleMark(s[side], path) }));
    },
    selectOnly(id: number, side: PaneSide, path: string): void {
      mut(id, (s) => ({ ...s, [side]: selectOnly(s[side], path) }));
    },
    selectRange(id: number, side: PaneSide, path: string, shown?: string[]): void {
      mut(id, (s) => ({ ...s, [side]: selectRange(s[side], path, shown) }));
    },
    clearMarks(id: number, side: PaneSide): void {
      mut(id, (s) => ({ ...s, [side]: clearMarks(s[side]) }));
    },
    /** Keep only the marks in `shown` — a filter hid the rest, and an action must never
     *  reach entries the user can't see. */
    keepMarks(id: number, side: PaneSide, shown: string[]): void {
      mut(id, (s) => {
        const keep = new Set(shown);
        const marked = new Set([...s[side].marked].filter((p) => keep.has(p)));
        return marked.size === s[side].marked.size ? s : { ...s, [side]: { ...s[side], marked } };
      });
    },
    pushOp(id: number, op: PendingOp): void {
      mut(id, (s) => ({ ...s, pending: [...s.pending, op] }));
    },
    progress(id: number, p: TransferProgressDto): void {
      mut(id, (s) => applyProgress(s, p));
    },
    opDone(id: number, ok: boolean, error?: string, opId?: number, denied = false, canceled = false): void {
      mut(id, (s) => applyOpDone(s, ok, error, opId, denied, canceled));
    },
    /** The "Permission denied" dialog for `opIds` closed: they leave `denied` (ops refused
     *  meanwhile stay, for the next dialog); any it didn't finish become the session's
     *  error (`remaining`), so they stay visible; `refresh` re-lists what it changed. */
    resolveDenied(id: number, opIds: number[], remaining: string | undefined, refresh: PaneSide | 'both' | undefined): void {
      mut(id, (s) => ({
        ...s,
        denied: s.denied.filter((d) => !opIds.includes(d.opId)),
        error: remaining ?? s.error,
        refresh: refresh ? mergeRefresh(s.refresh, refresh) : s.refresh
      }));
    },
    setPreview(id: number, preview: Preview): void {
      mut(id, (s) => ({ ...s, preview }));
    },
    clearPreview(id: number): void {
      mut(id, (s) => ({ ...s, preview: undefined }));
    },
    clearRefresh(id: number): void {
      mut(id, (s) => ({ ...s, refresh: undefined }));
    },
    /** Drop the surfaced op error — called when a new batch is enqueued, so a fresh
     *  action starts clean while a finished batch's error still lingered until now. */
    clearError(id: number): void {
      mut(id, (s) => ({ ...s, error: undefined }));
    },
    /** A soft error (e.g. a failed listing reported as `sftp-disconnected`, §4.3). The
     *  core emits it only for a remote `ListDir`, so clear just the remote pane's loading
     *  (leaving it set strands it on "Loading…"); a legit in-flight local listing keeps
     *  its own spinner. */
    sessionError(id: number, error: string): void {
      mut(id, (s) => ({ ...s, error, remote: { ...s.remote, loading: false } }));
    },
    remove(id: number): void {
      update((m) => {
        if (!m.has(id)) return m;
        const next = new Map(m);
        next.delete(id);
        return next;
      });
    }
  };
}

export const sftp = createSftp();
