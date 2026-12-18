<script lang="ts">
  // A live SFTP tab (tech-gui.md §3.2). One instance per SFTP session, kept mounted for
  // the session's life — hidden, not destroyed, when another entity is active — so pane
  // state survives tab switches. Opens the session on mount, drives both panes via the
  // sftp_* commands, and reads its per-session state from the sftp store (fed by the
  // `sftp-*` events, §3.4). Local browsing uses list_local_dir (returns directly);
  // remote uses sftp_list (arrives as an event). Semantic tokens only (§5.1).
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { Button, Icon } from '$lib/theme';
  import Modal from '$lib/components/Modal.svelte';
  import Switch from '$lib/components/Switch.svelte';
  import ContextMenu, { type ContextMenuItem } from '$lib/components/ContextMenu.svelte';
  import SftpPane from './SftpPane.svelte';
  import FileEditor from './FileEditor.svelte';
  import SftpTerminalDrawer from './SftpTerminalDrawer.svelte';
  import AutomationRunDialog from './AutomationRunDialog.svelte';
  import { isEditableFile, languageForFile } from './fileEdit';
  import { formFromHost, formToInput } from './hostForm';
  import { pastedPath } from './pathClipboard';
  import type { FileEntryDto, AutomationDto, SnippetDto, SudoOpDto } from '$lib/bindings';
  import { askSudo } from '$lib/stores/sudo';
  import { describeSudoOp, leftoverMessage } from './sftpSudo';
  import { get } from 'svelte/store';
  import { sessions, type Session } from '$lib/stores/sessions';
  import { hosts } from '$lib/stores/hosts';
  import { sftp, markedEntries, formatBytes, mergeRefresh, type Pane, type PaneSide, type PendingOp } from '$lib/stores/sftp';
  import { canCut, pasteLabel, pastePlan, type FileClip } from './sftpClipboard';
  import PathBar from './PathBar.svelte';
  import { baseName, rememberPath } from './pathSuggestions';
  import { opKey, readyOps } from '$lib/stores/sftpQueue';
  import { lastError } from '$lib/stores/notifications';
  import { runAutomationNow, snippets } from '$lib/stores/automations';
  import { palette } from '$lib/stores/palette';
  import { sftpBookmarks, defaultBookmarkPath, newBookmarkId, type SftpBookmark } from '$lib/stores/sftpBookmarks';
  import {
    sftpOpen,
    sftpList,
    sftpListEntries,
    sftpClose,
    sftpUpload,
    sftpDownload,
    sftpDownloadDir,
    sftpMkdir,
    sftpRename,
    sftpCopy,
    sftpDelete,
    sftpCancel,
    sftpCreateFile,
    sftpChmod,
    sftpCompress,
    sftpExtract,
    localMkdir,
    localCreateFile,
    localRename,
    localTrash,
    sftpPreview,
    sftpReadFile,
    sftpWriteFile,
    sftpSudo,
    listLocalDir,
    previewLocalFile,
    readLocalFile,
    writeLocalFile,
    listAutomations,
    listSnippets,
    reloadHosts,
    saveHost,
    sftpDefaultPath
  } from '$lib/ipc/commands';
  import { isOnePasswordReference } from './onePasswordRef';
  import {
    archiveNameFor,
    existingNames,
    extractFolderName,
    formatMode,
    freeName,
    modeToOctal,
    parseOctalMode
  } from './sftpListView';
  import { folderName, guardWindowDrops, itemsLabel, type DragSource, type DropPlan, type Dropped } from './sftpDrag';
  import { commandInFolder, fillFilePlaceholder, sftpMenuGroups, type SnippetTarget } from './snippetPlaceholders';

  let { session, active }: { session: Session; active: boolean } = $props();

  let backendId = $state<number | undefined>(undefined);
  let openError = $state<string | undefined>(undefined);
  let destroyed = false;
  let mirrored: string | undefined;

  // Queued mutations not yet sent. The pump effect starts whichever `readyOps` allows —
  // side by side within a batch, batches in order, never two on one path (see
  // stores/sftpQueue.ts) — and each sent op then waits in the store's `pending` for the
  // `sftp-op-done` carrying its id.
  type QueuedOp = Omit<PendingOp, 'id'> & { id: number; send: (opId: number) => Promise<void> };
  let outbox = $state.raw<QueuedOp[]>([]);
  let nextOpId = 1;
  let nextBatch = 1;

  // A pending name input: a new folder or file, a rename (with the entry being renamed),
  // or the archive a compress makes (with the entries going in). `side` is the pane it
  // acts in — the left one only while it shows this computer.
  type PromptKind = 'mkdir' | 'file' | 'rename' | 'compress';
  let prompt = $state<{ kind: PromptKind; side: PaneSide; value: string; target?: FileEntryDto; entries?: FileEntryDto[] } | null>(
    null
  );

  // A transfer that would overwrite what is already there, waiting for the user to say
  // overwrite, skip those, or cancel.
  let overwriteAsk = $state<{ kind: 'upload' | 'download'; entries: FileEntryDto[]; destDir: string; existing: string[] } | null>(null);

  // The permissions dialog: the entries it sets, and the mode as typed / ticked.
  let chmodForm = $state<{ entries: FileEntryDto[]; mode: number; text: string } | null>(null);

  // The open right-click menu, if any — built fresh from the current selection each time
  // it opens (see openEntryMenu/openEmptyMenu), so its items always match what's marked.
  let contextMenu = $state<{ side: PaneSide; x: number; y: number; items: ContextMenuItem[] } | null>(
    null
  );

  // The open file editor, if any (one at a time, §2) — holds the content already read
  // from disk, so the editor mounts with it ready rather than loading async itself.
  let fileEditor = $state<{ side: PaneSide; path: string; language: string; content: string } | null>(
    null
  );

  // "Run automation with this file" (a file's context menu, both panes): once an automation is
  // picked from the fresh-fetched, file-eligible list, this holds the automation plus the
  // values to prefill AutomationRunDialog with — the clicked file's path in the automation's first
  // `'text'` param (there's no schema for "this param wants a file", so the first one
  // is the documented convention), and, for a remote-pane file, this session's host in
  // the automation's `'host'` param, if it has one — the file already lives on that host.
  let fileAutomationRun = $state<{ automation: AutomationDto; initialValues: Record<string, string> } | null>(null);

  // Delete is destructive and irreversible (no trash can over SFTP), so — unlike the
  // other mutations here — it asks first. Reads the live `remoteMarked` selection at
  // confirm time rather than snapshotting it, same as `remove()` already did.
  let deleteConfirm = $state(false);

  // The edit form for a favorite folder (starred in a path bar, see stores/sftpBookmarks.ts).
  let bookmarkForm = $state<{ id?: string; name: string; path: string; isDefault: boolean; host?: string } | null>(null);

  // The local pane can be hidden to see more of the remote side; the drawer terminal
  // (SftpTerminalDrawer, cd'd into the remote path at the moment it opens) docks below
  // both panes. Both are plain UI state, not persisted — they live as long as this
  // component does (the whole SFTP tab's life, §3.2), same as everything else here.
  let hideLocal = $state(false);
  let showTerminal = $state(false);

  // The left pane normally browses this machine. Pointed at the host instead, it shows a
  // second folder there, so files can be moved between two folders on one machine (drag,
  // or the Move buttons). It lists through a second SFTP session of its own: the backend
  // routes a session's listings to its one remote pane, so the right pane's session
  // can't feed it. Moves still go through the right pane's session — same host, same
  // paths. Everything below that takes a `side` keeps 'local' meaning "the left pane",
  // whichever of the two it is showing.
  let leftHost = $state(false);
  let leftId = $state<number | undefined>(undefined);
  // Bound to the drawer while it's mounted, so "Run snippet here" can hand it a
  // command. The drawer queues internally if it is still connecting, which is the
  // normal case when the same click both opens it and runs something.
  let terminalDrawer = $state<{ runCommand: (command: string) => void } | undefined>();
  const MIN_TERMINAL_HEIGHT = 140;
  const MAX_TERMINAL_HEIGHT = 640;
  let terminalHeight = $state(260);
  let resizingTerminal = false;
  let resizeStartY = 0;
  let resizeStartHeight = 0;

  function startTerminalResize(event: PointerEvent): void {
    resizingTerminal = true;
    resizeStartY = event.clientY;
    resizeStartHeight = terminalHeight;
    window.addEventListener('pointermove', onTerminalResizeMove);
    window.addEventListener('pointerup', stopTerminalResize);
  }

  function onTerminalResizeMove(event: PointerEvent): void {
    if (!resizingTerminal) return;
    const delta = resizeStartY - event.clientY; // dragging the handle up grows the drawer
    terminalHeight = Math.min(MAX_TERMINAL_HEIGHT, Math.max(MIN_TERMINAL_HEIGHT, resizeStartHeight + delta));
  }

  function stopTerminalResize(): void {
    resizingTerminal = false;
    window.removeEventListener('pointermove', onTerminalResizeMove);
    window.removeEventListener('pointerup', stopTerminalResize);
  }

  const view = $derived(backendId != null ? $sftp.get(backendId) : undefined);
  const leftSession = $derived(leftId != null ? $sftp.get(leftId) : undefined);
  const connectingPane: Pane = { path: '', entries: [], loading: true, marked: new Set() };
  const leftPane = $derived(
    !view
      ? connectingPane
      : !leftHost
        ? view.local
        : leftSession
          ? { ...leftSession.remote, error: leftSession.remote.error ?? leftSession.error }
          : connectingPane
  );
  // The progress bar: one transfer as before, several (a batch running side by side)
  // as their combined bytes, named by the oldest with a count of the rest.
  const transfers = $derived(view?.transfers ?? []);
  const queuedTransfers = $derived(outbox.filter((op) => op.kind === 'upload' || op.kind === 'download').length);
  const transfer = $derived(
    transfers.length === 0
      ? undefined
      : {
          kind: transfers[0].kind,
          name: transfers[0].name,
          others: transfers.length - 1 + queuedTransfers,
          done: transfers.reduce((sum, t) => sum + t.done, 0),
          total: transfers.reduce((sum, t) => sum + t.total, 0)
        }
  );

  const leftMarked = $derived(markedEntries(leftPane));
  // Files and folders alike: a folder uploads with everything below it.
  const localUploads = $derived(leftHost ? [] : leftMarked.filter((e) => e.name !== '..'));
  const remoteMarked = $derived(view ? markedEntries(view.remote) : []);
  // Files and folders alike: a folder downloads with everything below it.
  const remoteDownloads = $derived(remoteMarked.filter((e) => e.name !== '..'));
  const singleRemoteMark = $derived(remoteMarked.length === 1 ? remoteMarked[0] : undefined);

  function errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  function joinRemote(dir: string, name: string): string {
    return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
  }

  function joinLocal(dir: string, name: string): string {
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
    return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
  }

  async function refreshLocal(path: string): Promise<void> {
    const id = backendId;
    if (id == null) return;
    sftp.beginLoading(id, 'local');
    try {
      const entries = await listLocalDir(path);
      sftp.listing(id, 'local', path, entries);
    } catch (err) {
      sftp.paneError(id, 'local', errMsg(err));
    }
  }

  /** Re-lists the left pane at `path`, on whichever side it is showing. */
  function refreshLeft(path: string): void {
    if (!leftHost) {
      void refreshLocal(path);
      return;
    }
    const id = leftId;
    if (id == null) return;
    sftp.beginLoading(id, 'remote');
    void sftpList(id, path).catch((err) => sftp.paneError(id, 'remote', errMsg(err)));
  }

  /** The store slot behind the left pane: this session's local side, or the second
   *  session's remote one. */
  function leftSlot(): { id: number | undefined; side: PaneSide } {
    return leftHost ? { id: leftId, side: 'remote' } : { id: backendId, side: 'local' };
  }

  function closeLeftSession(): void {
    const id = leftId;
    leftId = undefined;
    if (id == null) return;
    void sftpClose(id).catch(() => {});
    sftp.remove(id);
  }

  // Switches the left pane between this machine and a second folder on the host, which
  // starts where the right pane is. Back on local, the second session is closed rather
  // than kept idle, and the local pane is still where it was left.
  async function setLeftHost(on: boolean): Promise<void> {
    if (on === leftHost || !view) return;
    if (!on) {
      leftHost = false;
      closeLeftSession();
      return;
    }
    leftHost = true;
    const start = view.remote.path || '/';
    let id: number;
    try {
      id = await sftpOpen(session.hostName);
    } catch (err) {
      leftHost = false;
      lastError.set(errMsg(err));
      return;
    }
    if (destroyed || !leftHost || leftId != null) {
      void sftpClose(id).catch(() => {});
      return;
    }
    leftId = id;
    sftp.open(id, session.hostName);
    refreshLeft(start);
  }

  // The local pane's first listing: the default bookmark's folder if there is one, else
  // home. A default that no longer lists (deleted, unplugged drive) falls back to home
  // and says why, rather than opening the tab on an error.
  async function openLocal(home: string): Promise<void> {
    await sftpBookmarks.hydrate();
    const start = defaultBookmarkPath(get(sftpBookmarks));
    const id = backendId;
    if (start && id != null) {
      sftp.beginLoading(id, 'local');
      try {
        sftp.listing(id, 'local', start, await listLocalDir(start));
        return;
      } catch (err) {
        lastError.set(`Default folder ${start}: ${errMsg(err)}`);
      }
    }
    await refreshLocal(home);
  }

  // Favorites: this computer's, or this host's (by name) — whichever a pane shows.
  const favoritesOn = (onHost: boolean): SftpBookmark[] =>
    $sftpBookmarks.filter((b) => (onHost ? b.host === session.hostName : !b.host));

  function toggleFavorite(onHost: boolean, path: string): void {
    if (!path) return;
    const existing = favoritesOn(onHost).find((b) => b.path === path);
    if (existing) sftpBookmarks.remove(existing.id);
    else
      sftpBookmarks.save({
        id: newBookmarkId(),
        name: baseName(path),
        path,
        isDefault: false,
        ...(onHost ? { host: session.hostName } : {})
      });
  }

  function goToBookmark(bookmark: SftpBookmark): void {
    if (bookmark.host) {
      void refreshRemote(bookmark.path);
      return;
    }
    hideLocal = false;
    if (leftHost) return;
    void refreshLocal(bookmark.path);
  }

  function openBookmarkForm(bookmark: SftpBookmark): void {
    bookmarkForm = { ...bookmark };
  }

  function submitBookmarkForm(): void {
    const form = bookmarkForm;
    if (!form) return;
    const name = form.name.trim();
    const path = form.path.trim();
    if (!name || !path) return;
    sftpBookmarks.save({
      id: form.id ?? newBookmarkId(),
      name,
      path,
      isDefault: form.host ? false : form.isDefault,
      ...(form.host ? { host: form.host } : {})
    });
    bookmarkForm = null;
  }

  function openBookmarkContextMenu(bookmark: SftpBookmark, event: MouseEvent): void {
    contextMenu = {
      side: 'local',
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: 'Open', icon: 'folder', onSelect: () => goToBookmark(bookmark) },
        { label: 'Edit…', icon: 'edit', onSelect: () => openBookmarkForm(bookmark) },
        ...(bookmark.host
          ? []
          : [
              {
                label: bookmark.isDefault ? 'Unset as default' : 'Set as default',
                icon: 'check' as const,
                onSelect: () => sftpBookmarks.save({ ...bookmark, isDefault: !bookmark.isDefault })
              }
            ]),
        { label: 'Remove', icon: 'trash', danger: true, onSelect: () => sftpBookmarks.remove(bookmark.id) }
      ]
    };
  }

  function refreshRemote(path: string): void {
    const id = backendId;
    if (id == null) return;
    sftp.beginLoading(id, 'remote');
    void sftpList(id, path).catch((err) => sftp.paneError(id, 'remote', errMsg(err)));
  }

  onMount(() => {
    void refreshSnippets();
    void (async () => {
      let home = '/';
      try {
        home = (await window.remoty?.homeDir()) ?? '/';
      } catch {
        home = '/';
      }
      let id: number;
      try {
        id = await sftpOpen(session.hostName);
      } catch (err) {
        sessions.setStatus(session.id, 'failed');
        openError = errMsg(err);
        lastError.set(errMsg(err));
        return;
      }
      if (destroyed) {
        void sftpClose(id).catch(() => {});
        return;
      }
      backendId = id;
      sftp.open(id, session.hostName);
      void openLocal(home);
      // The host's configured default path, if any (tech-gui.md §4.1) — otherwise the
      // server root, as before.
      const host = get(hosts).find((h) => h.name === session.hostName);
      let start = host?.defaultPath || '/';
      if (isOnePasswordReference(start)) {
        // Read from 1Password by the backend; if that fails, the root, and why.
        start = await sftpDefaultPath(session.hostName).then(
          (path) => path || '/',
          (err) => {
            lastError.set(`Default path: ${errMsg(err)}`);
            return '/';
          }
        );
      }
      refreshRemote(start);
    })();
  });

  onDestroy(() => {
    destroyed = true;
    if (backendId != null) {
      void sftpClose(backendId).catch(() => {});
      sftp.remove(backendId);
    }
    closeLeftSession();
  });

  // Mirror the store connection status to the sidebar dot (the sessions store is the
  // sidebar's source of truth); only on change, to avoid churning the sessions list.
  $effect(() => {
    if (view && view.status !== mirrored) {
      mirrored = view.status;
      sessions.setStatus(session.id, view.status);
    }
  });

  // Start every queued mutation that may run now; re-runs as ops finish (pending
  // shrinks) or new batches arrive.
  $effect(() => {
    const id = backendId;
    if (id == null || !view || outbox.length === 0) return;
    const ready = readyOps(outbox, view.pending);
    if (ready.length === 0) return;
    outbox = outbox.filter((op) => !ready.includes(op));
    for (const { send, ...op } of ready) {
      sftp.pushOp(id, op);
      void send(op.id).catch(onDispatchError(id, op.id));
    }
  });

  // Re-list the affected pane once every queued mutation has drained — the FS changed
  // (§3.2). Gated on an empty outbox so a batch re-lists once at the end, not per op.
  $effect(() => {
    const id = backendId;
    if (id == null || !view || view.pending.length > 0 || outbox.length > 0 || !view.refresh) return;
    const target = view.refresh;
    sftp.clearRefresh(id);
    if (target === 'local' || target === 'both') refreshLeft(leftPane.path);
    if (target === 'remote' || target === 'both') refreshRemote(view.remote.path);
  });

  // Actions the server refused for lack of rights: once the batch has drained, offer to
  // run them as root in the app's sudo dialog (stores/sudo.ts). Whatever it doesn't
  // finish stays as the tab's error.
  let askingSudo = false;
  $effect(() => {
    const id = backendId;
    if (id == null || !view || askingSudo || view.denied.length === 0) return;
    if (view.pending.length > 0 || outbox.length > 0) return;
    const denied = view.denied;
    const hostName = session.hostName;
    askingSudo = true;
    void askSudo({
      hostName,
      actions: denied.map((d) => ({
        ...describeSudoOp(d.sudo),
        run: (password, remember) => sftpSudo(id, hostName, d.sudo, password, remember)
      })),
      alternative: { label: 'Open terminal', onSelect: () => (showTerminal = true) }
    }).then((outcome) => {
      askingSudo = false;
      const notDone = outcome.states.filter((s) => s.status !== 'done');
      const lastFailure = [...outcome.states].reverse().find((s) => s.status === 'failed')?.message;
      const refresh = denied.reduce<PaneSide | 'both' | undefined>((r, d) => mergeRefresh(r, d.refresh), undefined);
      sftp.resolveDenied(
        id,
        denied.map((d) => d.opId),
        leftoverMessage(notDone.length, lastFailure ?? (outcome.canceled ? undefined : denied[0]?.error)),
        outcome.states.some((s) => s.status === 'done') ? refresh : undefined
      );
    });
  });

  // The path bars: where to go (typed or picked), and the folders visited lately — this
  // computer's apart from the server's (the left pane can show either).
  let recentPaths = $state<{ local: string[]; host: string[] }>({ local: [], host: [] });
  // Remembered when a pane's path changes — only then, so the two panes (both on the
  // host, say) never take turns putting their own folder first.
  let seenLeft = '';
  let seenRight = '';
  $effect(() => {
    const left = leftPane.path ? `${leftHost ? 'host' : 'local'}:${leftPane.path}` : '';
    const right = view?.remote.path ?? '';
    untrack(() => {
      if (left && left !== seenLeft) {
        seenLeft = left;
        const key = leftHost ? 'host' : 'local';
        recentPaths = { ...recentPaths, [key]: rememberPath(recentPaths[key], leftPane.path) };
      }
      if (right && right !== seenRight) {
        seenRight = right;
        recentPaths = { ...recentPaths, host: rememberPath(recentPaths.host, right) };
      }
    });
  });
  const subfoldersOf = (pane: Pane | undefined): string[] =>
    (pane?.entries ?? []).filter((e) => e.isDir && e.name !== '..').map((e) => e.path);

  function goTo(side: PaneSide, path: string): void {
    lastSide = side;
    if (side === 'local') refreshLeft(path);
    else refreshRemote(path);
  }

  function navigate(side: PaneSide, entry: FileEntryDto): void {
    if (side === 'local') refreshLeft(entry.path);
    else refreshRemote(entry.path);
  }

  /** The store slot a pane's selection lives in (see leftSlot). */
  function slot(side: PaneSide): { id: number | undefined; side: PaneSide } {
    return side === 'local' ? leftSlot() : { id: backendId, side: 'remote' };
  }

  // Cut / copy / paste (the context menus, Ctrl+X / Ctrl+C / Ctrl+V). The clipboard is
  // this tab's own, so a paste always lands on the host it was copied on.
  let fileClip = $state<FileClip | null>(null);
  /** The pane last clicked in — where the keyboard shortcuts act. */
  let lastSide: PaneSide = 'remote';
  const onServer = (side: PaneSide): boolean => side === 'remote' || leftHost;
  const paneOf = (side: PaneSide) => (side === 'remote' ? view?.remote : leftPane);

  /** The marked entries of `side` — or `entry`, right-clicked outside the marking. */
  function clipEntries(side: PaneSide, entry?: FileEntryDto): FileEntryDto[] {
    const pane = paneOf(side);
    const marked = pane ? markedEntries(pane).filter((e) => e.name !== '..') : [];
    if (entry && !marked.some((e) => e.path === entry.path)) return entry.name === '..' ? [] : [entry];
    return marked;
  }

  function putOnClipboard(side: PaneSide, mode: 'copy' | 'cut', entry?: FileEntryDto): void {
    const entries = clipEntries(side, entry);
    if (entries.length === 0 || (mode === 'cut' && !canCut(onServer(side)))) return;
    fileClip = { mode, onServer: onServer(side), entries: entries.map(({ path, name, isDir }) => ({ path, name, isDir })) };
  }

  /** Pastes into `side`'s folder, or into `into` (a folder right-clicked). */
  function pasteInto(side: PaneSide, into?: FileEntryDto): void {
    const pane = paneOf(side);
    if (!pane || !fileClip) return;
    const dir = into?.isDir && into.name !== '..' ? into.path : pane.path;
    const plan = pastePlan(fileClip, onServer(side));
    const entries = fileClip.entries as FileEntryDto[];
    if (plan.kind === 'relocate') relocate(entries, dir, plan.mode);
    else if (plan.kind === 'upload') transferChecked('upload', entries, dir);
    else if (plan.kind === 'download') transferChecked('download', entries, dir);
    else return;
    // A cut is used up by its paste; a copy can be pasted again.
    if (fileClip.mode === 'cut') fileClip = null;
  }

  /** The Cut / Copy / Paste rows of a pane's menu (on `entry`, or on empty space). */
  function clipboardItems(side: PaneSide, entry?: FileEntryDto): ContextMenuItem[] {
    const plan = pastePlan(fileClip, onServer(side));
    const into = entry?.isDir && entry.name !== '..' ? entry.name : undefined;
    const paste: ContextMenuItem = {
      label: pasteLabel(fileClip, plan, into),
      icon: 'download',
      onSelect: () => pasteInto(side, entry),
      disabled: plan.kind === 'none',
      hint: plan.kind === 'none' ? plan.reason : undefined
    };
    if (!entry) return [paste];
    const count = clipEntries(side, entry).length;
    return [
      {
        label: count > 1 ? `Cut ${count} items` : 'Cut',
        icon: 'edit',
        onSelect: () => putOnClipboard(side, 'cut', entry),
        disabled: count === 0 || !canCut(onServer(side)),
        hint: canCut(onServer(side)) ? undefined : 'Files on this computer can be copied to the server, not moved'
      },
      { label: count > 1 ? `Copy ${count} items` : 'Copy', icon: 'file', onSelect: () => putOnClipboard(side, 'copy', entry), disabled: count === 0 },
      paste
    ];
  }

  function onClipboardKeys(e: KeyboardEvent): void {
    if (!active || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.closest('.xterm, .terminal-host'))) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
    if (window.getSelection()?.toString()) return;
    const key = e.key.toLowerCase();
    if (key === 'c' || key === 'x') {
      if (clipEntries(lastSide).length === 0) return;
      e.preventDefault();
      putOnClipboard(lastSide, key === 'x' ? 'cut' : 'copy');
    } else if (key === 'v' && fileClip) {
      e.preventDefault();
      pasteInto(lastSide);
    }
  }

  function toggleMark(side: PaneSide, path: string): void {
    lastSide = side;
    const at = slot(side);
    if (at.id != null) sftp.toggleMark(at.id, at.side, path);
  }

  function selectOnly(side: PaneSide, path: string): void {
    const at = slot(side);
    if (at.id != null) sftp.selectOnly(at.id, at.side, path);
  }

  function selectRange(side: PaneSide, path: string, shown: string[]): void {
    const at = slot(side);
    if (at.id != null) sftp.selectRange(at.id, at.side, path, shown);
  }

  function keepMarks(side: PaneSide, shown: string[]): void {
    const at = slot(side);
    if (at.id != null) sftp.keepMarks(at.id, at.side, shown);
  }

  function clearMarks(side: PaneSide): void {
    const at = slot(side);
    if (at.id != null) sftp.clearMarks(at.id, at.side);
  }

  /** Which filesystem a pane's files are on — the left pane's is the host's while it
   *  shows a folder there, and the right pane's session reads and writes those too. */
  function fsSide(side: PaneSide): PaneSide {
    return side === 'local' && leftHost ? 'remote' : side;
  }

  // The read-only fallback for a file `fileEdit.ts` won't open in the editor (too
  // large, or a known-binary extension) — truncated to the first 4096 bytes server/
  // fs-side (core/ssh/sftp.ts's readPreview/previewLocalFile), not loaded whole.
  async function preview(side: PaneSide, entry: FileEntryDto): Promise<void> {
    const id = backendId;
    if (id == null) return;
    if (fsSide(side) === 'local') {
      try {
        const content = await previewLocalFile(entry.path);
        sftp.setPreview(id, { path: entry.path, content });
      } catch (err) {
        lastError.set(errMsg(err));
      }
    } else {
      void sftpPreview(id, entry.path).catch((err) => lastError.set(errMsg(err)));
    }
  }

  // If a mutating invoke itself rejects (it never does for a normal enqueue, but an IPC
  // failure could), finish its pending op so the batch doesn't wait on it forever.
  function onDispatchError(id: number, opId: number): (err: unknown) => void {
    return (err) => {
      lastError.set(errMsg(err));
      sftp.opDone(id, false, errMsg(err), opId);
    };
  }

  /** One op of a batch: what it is, the path it writes (its conflict key), and how to
   *  send it once the queue lets it start. */
  type BatchOp = Pick<PendingOp, 'kind' | 'name' | 'refresh' | 'key' | 'sudo'> & {
    send: (sessionId: number, opId: number) => Promise<void>;
  };

  /** Queues `ops` as one batch — the unit that runs side by side (stores/sftpQueue.ts). */
  function enqueue(...ops: BatchOp[]): void {
    const id = backendId;
    if (id == null || !ops.length) return;
    // Clear the prior batch's lingering error only when starting from idle. Piling onto a
    // batch that is still draining must not wipe a failure it already recorded (that error
    // stays visible until the next fresh action — see applyOpDone).
    const draining = outbox.length > 0 || (view?.pending.length ?? 0) > 0;
    if (!draining) sftp.clearError(id);
    const batch = nextBatch++;
    outbox = [
      ...outbox,
      ...ops.map(({ send, ...op }) => ({ ...op, id: nextOpId++, batch, send: (opId: number) => send(id, opId) }))
    ];
  }

  /** A file, or a whole folder with everything below it (the backend tells which). Only
   *  a file can be redone with sudo; a dropped path that turns out to be a folder is
   *  never offered it (the backend doesn't mark a folder's refusal as one). */
  function uploadOp(localPath: string, remoteDir: string, name: string, isDir = false): BatchOp {
    const dest = joinRemote(remoteDir, name);
    return {
      kind: 'upload',
      name,
      refresh: 'remote',
      key: opKey('remote', dest),
      sudo: isDir ? undefined : { kind: 'upload', local: localPath, remote: dest },
      send: (sid, opId) => sftpUpload(sid, localPath, dest, opId)
    };
  }

  /** The listing of `dir` if a pane is showing it — what a transfer into it can be
   *  checked against without asking the server. */
  function listingOf(kind: 'upload' | 'download', dir: string): FileEntryDto[] | undefined {
    if (!view) return undefined;
    if (kind === 'upload') return view.remote.path === dir ? view.remote.entries : undefined;
    return !leftHost && view.local.path === dir ? view.local.entries : undefined;
  }

  /** The listing of `dir` on the side a transfer writes to, read for the check when no
   *  pane shows it (a drop onto a folder row). Unreadable: nothing to compare against. */
  async function fetchListing(kind: 'upload' | 'download', dir: string): Promise<FileEntryDto[]> {
    const id = backendId;
    try {
      if (kind === 'download') return await listLocalDir(dir);
      return id == null ? [] : await sftpListEntries(id, dir);
    } catch {
      return [];
    }
  }

  /** Uploads or downloads `entries` into `destDir` — asking first when that would
   *  replace something already there (a folder already there is merged into). */
  function transferChecked(kind: 'upload' | 'download', entries: FileEntryDto[], destDir: string): void {
    const list = entries.filter((e) => e.name !== '..');
    if (list.length === 0) return;
    const check = (listing: FileEntryDto[]): void => {
      const existing = existingNames(list.map((e) => e.name), listing);
      if (existing.length > 0) overwriteAsk = { kind, entries: list, destDir, existing };
      else runTransfer(kind, list, destDir);
    };
    const shown = listingOf(kind, destDir);
    if (shown) check(shown);
    else void fetchListing(kind, destDir).then(check);
  }

  function runTransfer(kind: 'upload' | 'download', entries: FileEntryDto[], destDir: string): void {
    enqueue(
      ...entries.map((e) => (kind === 'upload' ? uploadOp(e.path, destDir, e.name, e.isDir) : downloadOp(e.path, destDir, e.name, e.isDir)))
    );
  }

  function answerOverwrite(answer: 'overwrite' | 'skip'): void {
    const ask = overwriteAsk;
    overwriteAsk = null;
    if (!ask) return;
    const entries = answer === 'overwrite' ? ask.entries : ask.entries.filter((e) => !ask.existing.includes(e.name));
    runTransfer(ask.kind, entries, ask.destDir);
  }

  /** Stops every transfer: those running (each ends as canceled, not as an error) and
   *  those still queued. Other queued actions stay. */
  function cancelTransfers(): void {
    const id = backendId;
    if (id == null || !view) return;
    outbox = outbox.filter((op) => op.kind !== 'upload' && op.kind !== 'download');
    const running = view.pending.filter((op) => op.kind === 'upload' || op.kind === 'download').map((op) => op.id);
    if (running.length > 0) void sftpCancel(id, running).catch((err) => lastError.set(errMsg(err)));
  }

  /** A file, or a whole folder (`isDir`) with everything below it — one op, one
   *  progress bar, either way. */
  function downloadOp(remotePath: string, localDir: string, name: string, isDir = false): BatchOp {
    const dest = joinLocal(localDir, name);
    return {
      kind: 'download',
      name,
      refresh: 'local',
      key: opKey('local', dest),
      send: (sid, opId) => (isDir ? sftpDownloadDir : sftpDownload)(sid, dest, remotePath, opId)
    };
  }

  function upload(): void {
    if (!view) return;
    transferChecked('upload', localUploads, view.remote.path);
  }

  // Dropped from the file manager: files or folders, which the backend tells apart.
  function uploadExternal(paths: string[], destDir: string): void {
    const entries = paths
      .map((path): FileEntryDto => ({ path, name: path.split(/[\\/]/).pop() ?? '', size: 0, isDir: false }))
      .filter((file) => file.name && file.name !== '.' && file.name !== '..');
    transferChecked('upload', entries, destDir);
  }

  function download(): void {
    if (!view) return;
    transferChecked('download', remoteDownloads, view.local.path);
  }

  // Moves or copies `entries` into `destDir` on the host. A move is an SFTP rename, so a
  // whole folder moves as cheaply as a file; a copy runs `cp` on the host, so the data
  // never travels through this machine (and the backend refuses to overwrite). Both
  // panes re-list afterwards. Onto itself, or a folder into itself or below it, is left
  // out. A copy's key is its destination — that's the path it writes.
  function relocate(entries: FileEntryDto[], destDir: string, mode: 'move' | 'copy'): void {
    enqueue(
      ...entries
        .filter((e) => e.name !== '..')
        .flatMap((entry): BatchOp[] => {
          const dest = joinRemote(destDir, entry.name);
          if (dest === entry.path || destDir === entry.path || destDir.startsWith(`${entry.path}/`)) return [];
          return [
            mode === 'move'
              ? {
                  kind: 'rename',
                  name: entry.name,
                  refresh: 'both',
                  key: opKey('remote', entry.path),
                  sudo: { kind: 'rename', from: entry.path, to: dest },
                  send: (sid, opId) => sftpRename(sid, entry.path, dest, opId)
                }
              : {
                  kind: 'copy',
                  name: entry.name,
                  refresh: 'both',
                  key: opKey('remote', dest),
                  sudo: { kind: 'copy', from: entry.path, to: dest },
                  send: (sid, opId) => sftpCopy(sid, entry.path, dest, opId)
                }
          ];
        })
    );
  }

  function leftToRight(mode: 'move' | 'copy'): void {
    if (view) relocate(leftMarked, view.remote.path, mode);
  }

  function rightToLeft(mode: 'move' | 'copy'): void {
    relocate(remoteMarked, leftPane.path, mode);
  }

  // Drag and drop (sftpDrag.ts). Both panes behave alike: what a drop does depends only
  // on which machine each side is on — between this computer and the host it's an
  // upload or a download, on one machine a move (Ctrl/Option: a copy, on the host). A
  // drop lands in the pane's folder, or in the folder row it is let go on.

  /** Whether a pane shows the host's files (the right always; the left when switched). */
  function onHost(side: PaneSide): boolean {
    return side === 'remote' || leftHost;
  }

  /** `path` without its last part (`/a/b` → `/a`, `C:\a` → `C:`), trailing separators ignored. */
  function parentDir(path: string): string {
    const trimmed = trimSep(path);
    const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    return at <= 0 ? '/' : trimmed.slice(0, at);
  }

  function trimSep(path: string): string {
    return path.replace(/[\\/]+$/, '') || '/';
  }

  /** Into the folder it is already in, onto itself, or into a folder below itself. */
  function goesNowhere(entry: FileEntryDto, dir: string): boolean {
    const to = trimSep(dir);
    const from = trimSep(entry.path);
    return to === from || to.startsWith(`${from}/`) || to.startsWith(`${from}\\`) || to === trimSep(parentDir(entry.path));
  }

  function planDrop(side: PaneSide, source: DragSource, dir: string, copy: boolean): DropPlan | null {
    if (!view) return null;
    const into = folderName(dir);
    const toHost = onHost(side);
    if (source.kind === 'files') {
      // From the file manager: only to the host — this computer has them already.
      return toHost ? { effect: 'copy', action: 'upload', label: `Upload to ${into}` } : null;
    }
    const what = itemsLabel(source.entries);
    const fromHost = onHost(source.from);
    if (fromHost !== toHost) {
      return toHost
        ? { effect: 'copy', action: 'upload', label: `Upload ${what} to ${into}` }
        : { effect: 'copy', action: 'download', label: `Download ${what} to ${into}` };
    }
    if (source.entries.some((e) => goesNowhere(e, dir))) return null;
    // This computer only moves (a rename); the host copies too, with `cp` there.
    if (copy && !toHost) return null;
    return copy
      ? { effect: 'copy', action: 'copy', label: `Copy ${what} into ${into}` }
      : { effect: 'move', action: 'move', label: `Move ${what} into ${into}` };
  }

  function dropInto(side: PaneSide, dropped: Dropped, dir: string, copy: boolean): void {
    if (!view || planDrop(side, dropped.kind === 'files' ? { kind: 'files' } : dropped, dir, copy) === null) return;
    if (dropped.kind === 'files') {
      uploadExternal(dropped.paths, dir);
      return;
    }
    const toHost = onHost(side);
    const fromHost = onHost(dropped.from);
    if (fromHost && toHost) relocate(dropped.entries, dir, copy ? 'copy' : 'move');
    else if (toHost) transferChecked('upload', dropped.entries, dir);
    else if (fromHost) transferChecked('download', dropped.entries, dir);
    else moveLocal(dropped.entries, dir);
  }

  /** On this computer, into another folder; a name already there is refused, not replaced. */
  function moveLocal(entries: FileEntryDto[], dir: string): void {
    void localAction(async () => {
      for (const entry of entries) await localRename(entry.path, joinLocal(dir, entry.name));
    });
  }

  // While this tab is shown, a drop outside the panes does nothing (rather than the
  // window opening the dropped file).
  $effect(() => {
    if (active) return guardWindowDrops();
  });

  function remove(): void {
    enqueue(
      ...remoteMarked.map(
        (entry): BatchOp => ({
          kind: 'delete',
          name: entry.name,
          refresh: 'remote',
          key: opKey('remote', entry.path),
          sudo: { kind: 'delete', path: entry.path },
          send: (sid, opId) => sftpDelete(sid, entry.path, opId)
        })
      )
    );
  }

  function confirmRemove(): void {
    remove();
    deleteConfirm = false;
  }

  function openPrompt(kind: PromptKind, side: PaneSide = 'remote'): void {
    if (side === 'local' && leftHost) return;
    const marked = side === 'remote' ? remoteMarked : leftMarked.filter((e) => e.name !== '..');
    if (kind === 'rename') {
      if (marked.length === 1) prompt = { kind, side, value: marked[0].name, target: marked[0] };
    } else if (kind === 'compress') {
      if (marked.length > 0 && view) prompt = { kind, side, value: archiveNameFor(marked.map((e) => e.name), view.remote.path), entries: marked };
    } else {
      prompt = { kind, side, value: '' };
    }
  }

  /** "Extract here": unpacks the archive into a new folder named after it (numbered
   *  when that name is taken), never over what is there. */
  function extractHere(entry: FileEntryDto): void {
    const folder = extractFolderName(entry.name);
    if (!view || !folder) return;
    const dest = joinRemote(view.remote.path, freeName(folder, view.remote.entries));
    enqueue({
      kind: 'extract',
      name: entry.name,
      refresh: 'remote',
      key: opKey('remote', dest),
      send: (sid, opId) => sftpExtract(sid, entry.path, dest, opId)
    });
  }

  function openChmod(): void {
    const entries = remoteMarked;
    if (entries.length === 0) return;
    const mode = entries[0].mode ?? (entries[0].isDir ? 0o755 : 0o644);
    chmodForm = { entries, mode, text: modeToOctal(mode) };
  }

  function toggleModeBit(bit: number): void {
    if (!chmodForm) return;
    const mode = chmodForm.mode ^ bit;
    chmodForm = { ...chmodForm, mode, text: modeToOctal(mode) };
  }

  function typeMode(text: string): void {
    if (!chmodForm) return;
    const mode = parseOctalMode(text);
    chmodForm = { ...chmodForm, text, mode: mode ?? chmodForm.mode };
  }

  function submitChmod(): void {
    const form = chmodForm;
    if (!form || parseOctalMode(form.text) === undefined) return;
    const mode = form.mode;
    enqueue(
      ...form.entries.map(
        (entry): BatchOp => ({
          kind: 'chmod',
          name: entry.name,
          refresh: 'remote',
          key: opKey('remote', entry.path),
          sudo: { kind: 'chmod', path: entry.path, mode },
          send: (sid, opId) => sftpChmod(sid, entry.path, mode, opId)
        })
      )
    );
    chmodForm = null;
  }

  // This computer's side: a new folder or file, a rename, a move to the trash. They
  // return at once, so they skip the queue and the pane re-lists straight after.
  async function localAction(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      lastError.set(errMsg(err));
    }
    if (view) void refreshLocal(view.local.path);
  }

  function trashLocal(): void {
    const entries = leftMarked.filter((e) => e.name !== '..');
    if (leftHost || entries.length === 0) return;
    void localAction(async () => {
      for (const entry of entries) await localTrash(entry.path);
    });
  }

  function openEntry(side: PaneSide, entry: FileEntryDto): void {
    if (entry.isDir) navigate(side, entry);
    else void openFile(side, entry);
  }

  // The one "open a file" action (tech-gui.md §3.2) — double-click, Enter, and the
  // context menu's "Open" all funnel through here. `fileEdit.ts`'s isEditableFile
  // decides which of the two paths below runs; there's no separate user-facing "Edit".
  async function openFile(side: PaneSide, entry: FileEntryDto): Promise<void> {
    if (isEditableFile(entry.name, entry.size)) await openEditor(side, entry);
    else await preview(side, entry);
  }

  // Opens the file editor: reads the file whole up front — unlike the preview, which is
  // deliberately truncated — so the editor mounts with content already in hand.
  // `fileEdit.ts`'s isEditableFile already gated this to a size the process can hold
  // comfortably.
  async function openEditor(side: PaneSide, entry: FileEntryDto): Promise<void> {
    const id = backendId;
    if (id == null) return;
    try {
      const content =
        fsSide(side) === 'remote' ? await sftpReadFile(id, entry.path) : await readLocalFile(entry.path);
      fileEditor = { side, path: entry.path, language: languageForFile(entry.name), content };
    } catch (err) {
      lastError.set(errMsg(err));
    }
  }

  async function saveEditor(content: string): Promise<void> {
    const id = backendId;
    const editing = fileEditor;
    if (id == null || !editing || !view) return;
    if (editing.side === 'local' && leftHost) {
      await writeRemoteFile(id, editing.path, content);
      refreshLeft(leftPane.path);
    } else if (editing.side === 'remote') {
      await writeRemoteFile(id, editing.path, content);
      refreshRemote(view.remote.path);
    } else {
      await writeLocalFile(editing.path, content);
      void refreshLocal(view.local.path);
    }
  }

  /** Saves a remote file from the editor; when the server refuses for lack of rights,
   *  offers to save it as root (the app's sudo dialog) and only fails if that doesn't. */
  async function writeRemoteFile(id: number, path: string, content: string): Promise<void> {
    try {
      await sftpWriteFile(id, path, content);
    } catch (err) {
      if (!/permission denied/i.test(errMsg(err))) throw err;
      const op: SudoOpDto = { kind: 'write', path, content };
      const outcome = await askSudo({
        hostName: session.hostName,
        actions: [{ ...describeSudoOp(op), run: (password, remember) => sftpSudo(id, session.hostName, op, password, remember) }]
      });
      if (outcome.states[0]?.status !== 'done') throw err;
    }
  }

  function closeEditor(): void {
    fileEditor = null;
  }

  // Right-click menus (tech-gui.md §3.2): built fresh from the current selection each
  // time one opens, so a batch right-click (an entry inside an existing multi-mark, see
  // SftpPane's oncontextmenu) offers the batch actions rather than just the one entry.
  // The remote side renames, deletes, sets permissions and packs/unpacks through the
  // core; the local side has new folder/file, rename and move-to-trash.
  // Fetches the current Automation library fresh (this tab never keeps its own copy — the
  // Snippets screen may have changed it since) and opens the searchable picker (the ⌘K
  // window) with the ones that can actually take a file: at least one `'text'` param to
  // hold its path. Selecting one opens AutomationRunDialog prefilled (see
  // fileAutomationRun's doc comment) rather than running immediately, so the user still
  // confirms/adjusts the other values first.
  async function openFileAutomationPicker(entry: FileEntryDto, hostName: string | undefined): Promise<void> {
    let eligible: AutomationDto[];
    try {
      eligible = (await listAutomations()).filter((f) => f.params.some((p) => p.kind === 'text'));
    } catch (err) {
      lastError.set(errMsg(err));
      return;
    }
    const id = await palette.pickOption({
      options: eligible.map((automation) => ({ id: automation.name, label: automation.name })),
      placeholder: `Run an automation with ${entry.name}…`,
      empty: 'No automations accept a file input yet.'
    });
    const automation = eligible.find((a) => a.name === id);
    if (!automation) return;
    const initialValues: Record<string, string> = {};
    const textParam = automation.params.find((p) => p.kind === 'text');
    if (textParam) initialValues[textParam.name] = entry.path;
    if (hostName) {
      const hostParam = automation.params.find((p) => p.kind === 'host');
      if (hostParam) initialValues[hostParam.name] = hostName;
    }
    fileAutomationRun = { automation, initialValues };
  }

  // The remote right-click menu's snippets: those in the "SFTP menu" category that fit
  // what was clicked, one submenu each (snippetPlaceholders.ts's `sftpMenuGroups`). An
  // entry (file or folder) gets the ones whose only placeholder is `{{file}}`, filled with
  // its path; empty space gets the ones with no placeholder, run in the folder being
  // browsed. Either way the command is typed into the drawer terminal on this host —
  // opening it first if it's closed. Remote pane only: the drawer is a shell *on the
  // host*, so a local path would mean nothing in it.
  async function refreshSnippets(): Promise<void> {
    try {
      // Fresh: the Snippets screen may have changed the library since.
      snippets.set(await listSnippets());
    } catch {
      // Keep what's there; the menu just shows the last known snippets.
    }
  }

  function snippetMenuItems(target: SnippetTarget, path: string, disabled = false): ContextMenuItem[] {
    return sftpMenuGroups($snippets, target).map((group, i) => ({
      label: group.title,
      icon: 'snippets',
      separatorBefore: i === 0,
      disabled,
      hint: disabled ? 'A snippet runs on one entry at a time' : undefined,
      children: group.snippets.map((snippet) => ({
        label: snippet.name,
        hint: snippet.command.split(/\r?\n/)[0],
        onSelect: () =>
          runSnippetInDrawer(target === 'entry' ? fillFilePlaceholder(snippet.command, path) : commandInFolder(snippet.command, path))
      }))
    }));
  }

  function runSnippetInDrawer(command: string): void {
    showTerminal = true;
    // `bind:this` is only populated once the drawer has actually mounted, which is
    // after this tick — the drawer then queues the command itself until its shell
    // finishes connecting.
    void tick().then(() => terminalDrawer?.runCommand(command));
  }

  function remoteEntryMenuItems(
    currentView: NonNullable<typeof view>,
    entry: FileEntryDto
  ): ContextMenuItem[] {
    const count = remoteMarked.length;
    const downloads = remoteDownloads.length;
    return [
      { label: 'Open', icon: entry.isDir ? 'folder' : 'file', onSelect: () => openEntry('remote', entry), disabled: count > 1 },
      ...clipboardItems('remote', entry),
      ...(leftHost
        ? [
            { label: count > 1 ? `Move ${count} items to the left folder` : 'Move to the left folder', icon: 'arrow-left', onSelect: () => rightToLeft('move'), disabled: count === 0 },
            { label: count > 1 ? `Copy ${count} items to the left folder` : 'Copy to the left folder', icon: 'file', onSelect: () => rightToLeft('copy'), disabled: count === 0 }
          ] satisfies ContextMenuItem[]
        : [{ label: downloads > 1 ? `Download ${downloads} items` : 'Download', icon: 'download', onSelect: download, disabled: downloads === 0 }] satisfies ContextMenuItem[]),
      { label: 'Rename', icon: 'edit', onSelect: () => openPrompt('rename'), disabled: !singleRemoteMark },
      { label: 'Permissions…', icon: 'key', onSelect: openChmod, disabled: count === 0 },
      { label: count > 1 ? `Compress ${count} items…` : 'Compress…', icon: 'file', onSelect: () => openPrompt('compress'), disabled: count === 0 },
      ...(count === 1 && !entry.isDir && extractFolderName(entry.name)
        ? [{ label: 'Extract here', icon: 'folder', onSelect: () => extractHere(entry) } satisfies ContextMenuItem]
        : []),
      { label: count > 1 ? `Delete ${count} items` : 'Delete', icon: 'trash', danger: true, onSelect: () => (deleteConfirm = true), disabled: count === 0 },
      {
        label: 'Run automation with this file…',
        icon: 'play',
        onSelect: () => void openFileAutomationPicker(entry, session.hostName),
        disabled: entry.isDir
      },
      { label: 'New folder', icon: 'plus', onSelect: () => openPrompt('mkdir') },
      { label: 'New file', icon: 'file', onSelect: () => openPrompt('file') },
      { label: 'Refresh', icon: 'refresh', onSelect: () => refreshRemote(currentView.remote.path) },
      // A snippet takes one path, so a batch right-click doesn't offer them rather than
      // quietly running against just the entry under the cursor.
      ...snippetMenuItems('entry', entry.path, count > 1)
    ];
  }

  function remoteEmptyMenuItems(
    currentView: NonNullable<typeof view>
  ): ContextMenuItem[] {
    const folder = currentView.remote.path;
    return [
      ...clipboardItems('remote'),
      { label: 'New folder', icon: 'plus', onSelect: () => openPrompt('mkdir') },
      { label: 'New file', icon: 'file', onSelect: () => openPrompt('file') },
      { label: 'Refresh', icon: 'refresh', onSelect: () => refreshRemote(currentView.remote.path) },
      ...snippetMenuItems('folder', folder)
    ];
  }

  function localEntryMenuItems(currentView: NonNullable<typeof view>, entry: FileEntryDto): ContextMenuItem[] {
    const marked = leftMarked.length;
    if (leftHost) {
      return [
        { label: 'Open', icon: entry.isDir ? 'folder' : 'file', onSelect: () => openEntry('local', entry), disabled: marked > 1 },
        ...clipboardItems('local', entry),
        { label: marked > 1 ? `Move ${marked} items to the right folder` : 'Move to the right folder', icon: 'upload', onSelect: () => leftToRight('move'), disabled: marked === 0 },
        { label: marked > 1 ? `Copy ${marked} items to the right folder` : 'Copy to the right folder', icon: 'file', onSelect: () => leftToRight('copy'), disabled: marked === 0 },
        { label: 'Refresh', icon: 'refresh', onSelect: () => refreshLeft(leftPane.path) }
      ];
    }
    const uploads = localUploads.length;
    return [
      { label: 'Open', icon: entry.isDir ? 'folder' : 'file', onSelect: () => openEntry('local', entry), disabled: marked > 1 },
      ...clipboardItems('local', entry),
      { label: uploads > 1 ? `Upload ${uploads} items` : 'Upload', icon: 'upload', onSelect: upload, disabled: uploads === 0 },
      { label: 'Rename', icon: 'edit', onSelect: () => openPrompt('rename', 'local'), disabled: uploads !== 1 },
      { label: uploads > 1 ? `Move ${uploads} items to the trash` : 'Move to the trash', icon: 'trash', danger: true, onSelect: trashLocal, disabled: uploads === 0 },
      {
        label: 'Run automation with this file…',
        icon: 'play',
        // No host to prefill — this file isn't necessarily on any host yet. A remote
        // snippet's host param is left for the AutomationRunDialog's own picker.
        onSelect: () => void openFileAutomationPicker(entry, undefined),
        disabled: entry.isDir
      },
      { label: 'New folder', icon: 'plus', onSelect: () => openPrompt('mkdir', 'local') },
      { label: 'New file', icon: 'file', onSelect: () => openPrompt('file', 'local') },
      { label: 'Refresh', icon: 'refresh', onSelect: () => void refreshLocal(currentView.local.path) }
    ];
  }

  function localEmptyMenuItems(): ContextMenuItem[] {
    return [
      ...clipboardItems('local'),
      ...(leftHost
        ? []
        : ([
            { label: 'New folder', icon: 'plus', onSelect: () => openPrompt('mkdir', 'local') },
            { label: 'New file', icon: 'file', onSelect: () => openPrompt('file', 'local') }
          ] satisfies ContextMenuItem[])),
      { label: 'Refresh', icon: 'refresh', onSelect: () => refreshLeft(leftPane.path) }
    ];
  }

  function openEntryContextMenu(side: PaneSide, entry: FileEntryDto, event: MouseEvent): void {
    if (!view) return;
    lastSide = side;
    const items = side === 'remote' ? remoteEntryMenuItems(view, entry) : localEntryMenuItems(view, entry);
    contextMenu = { side, x: event.clientX, y: event.clientY, items };
  }

  // Right-click on a pane's current path: copy it, jump to a path from the clipboard, and
  // (remote side) make it the host's default path — where its terminals and this browser
  // open from now on.
  function pathMenuItems(side: PaneSide, currentView: NonNullable<typeof view>): ContextMenuItem[] {
    const path = side === 'local' ? leftPane.path : currentView.remote.path;
    const items: ContextMenuItem[] = [
      { label: 'Copy path', icon: 'file', onSelect: () => void copyPath(path), disabled: !path },
      { label: 'Paste path', icon: 'upload', onSelect: () => void pastePath(side) }
    ];
    if (side === 'remote') {
      const isDefault = get(hosts).find((h) => h.name === session.hostName)?.defaultPath === path;
      items.push({
        label: isDefault ? 'Already the default path' : 'Set as default path',
        icon: 'check',
        onSelect: () => void setDefaultPath(path),
        disabled: !path || isDefault
      });
    }
    return items;
  }

  function openPathContextMenu(side: PaneSide, event: MouseEvent): void {
    if (!view) return;
    contextMenu = { side, x: event.clientX, y: event.clientY, items: pathMenuItems(side, view) };
  }

  async function copyPath(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(path);
    } catch (err) {
      lastError.set(errMsg(err));
    }
  }

  async function pastePath(side: PaneSide): Promise<void> {
    let path: string | undefined;
    try {
      path = pastedPath(await navigator.clipboard.readText());
    } catch (err) {
      lastError.set(errMsg(err));
      return;
    }
    if (path === undefined) return;
    // A path that doesn't exist shows as the pane's listing error, like any other.
    if (side === 'local') refreshLeft(path);
    else refreshRemote(path);
  }

  // The same save the host form does, with only the default path changed — every other
  // setting (and a stored password or key, which the form leaves blank) is preserved.
  async function setDefaultPath(path: string): Promise<void> {
    const host = get(hosts).find((h) => h.name === session.hostName);
    if (!host) return;
    // A plain path now, even where the default came from 1Password before.
    const result = formToInput({ ...formFromHost(host), defaultPath: path, defaultPathFrom1P: false });
    if (!result.ok) {
      lastError.set(result.error);
      return;
    }
    try {
      await saveHost(result.input);
      await reloadHosts();
    } catch (err) {
      lastError.set(errMsg(err));
    }
  }

  function openEmptyContextMenu(side: PaneSide, event: MouseEvent): void {
    if (!view) return;
    lastSide = side;
    const items = side === 'remote' ? remoteEmptyMenuItems(view) : localEmptyMenuItems();
    contextMenu = { side, x: event.clientX, y: event.clientY, items };
  }

  function submitPrompt(): void {
    const id = backendId;
    const p = prompt;
    if (id == null || !view || !p) return;
    const value = p.value.trim();
    if (!value) return;
    prompt = null;
    if (p.side === 'local') {
      const dest = joinLocal(view.local.path, value);
      if (p.kind === 'mkdir') void localAction(() => localMkdir(dest));
      else if (p.kind === 'file') void localAction(() => localCreateFile(dest));
      else if (p.kind === 'rename' && p.target) {
        const from = p.target.path;
        void localAction(() => localRename(from, dest));
      }
      return;
    }
    const dir = view.remote.path;
    const dest = joinRemote(dir, value);
    if (p.kind === 'mkdir') {
      enqueue({
        kind: 'mkdir',
        refresh: 'remote',
        key: opKey('remote', dest),
        sudo: { kind: 'mkdir', path: dest },
        send: (sid, opId) => sftpMkdir(sid, dest, opId)
      });
    } else if (p.kind === 'file') {
      enqueue({
        kind: 'mkfile',
        name: value,
        refresh: 'remote',
        key: opKey('remote', dest),
        sudo: { kind: 'createFile', path: dest },
        send: (sid, opId) => sftpCreateFile(sid, dest, opId)
      });
    } else if (p.kind === 'compress' && p.entries) {
      const names = p.entries.map((e) => e.name);
      enqueue({
        kind: 'compress',
        name: value,
        refresh: 'remote',
        key: opKey('remote', dest),
        send: (sid, opId) => sftpCompress(sid, dir, names, dest, opId)
      });
    } else if (p.kind === 'rename' && p.target) {
      const from = p.target.path;
      enqueue({
        kind: 'rename',
        refresh: 'remote',
        key: opKey('remote', from),
        sudo: { kind: 'rename', from, to: dest },
        send: (sid, opId) => sftpRename(sid, from, dest, opId)
      });
    }
  }

  function closePreview(): void {
    if (backendId != null) sftp.clearPreview(backendId);
  }

  function transferPercent(done: number, total: number): number {
    return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  }

  const toolBtn =
    'inline-flex items-center gap-1 rounded-full border border-default px-2 py-1 text-xs ' +
    'font-medium text-muted transition hover:border-strong hover:bg-accent hover:text-accent-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
    'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ' +
    'disabled:hover:text-muted disabled:hover:border-default';
  const field =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-focus placeholder:text-faint';
</script>

<svelte:window onkeydown={onClipboardKeys} />

<!-- bg-surface fills behind the macOS traffic lights (no seam); the pt insets the
     panes below them. -->
<div class="absolute inset-0 flex flex-col bg-surface {active ? '' : 'hidden'}">
  {#if openError}
    <div class="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
      <p class="font-medium">Could not open SFTP on {session.hostName}</p>
      <p class="max-w-md text-sm text-muted">{openError}</p>
    </div>
  {:else if !view}
    <div class="flex flex-1 items-center justify-center p-10 text-center">
      <p class="text-sm text-muted">Connecting to {session.hostName}…</p>
    </div>
  {:else}
    <div class="grid min-h-0 flex-1 {hideLocal ? '' : 'grid-cols-2 divide-x divide-default'}">
      {#if !hideLocal}
        <SftpPane
          title={leftHost ? `${session.hostName} · 2` : 'Local'}
          pane={leftPane}
          side="local"
          showOwner={leftHost}
          onShownChange={(shown) => keepMarks('local', shown)}
          onNavigate={(e) => navigate('local', e)}
          onGoTo={(path) => goTo('local', path)}
          historyKey={leftHost ? 'host' : 'local'}
          onToggleMark={(p) => toggleMark('local', p)}
          onSelectOnly={(p) => selectOnly('local', p)}
          onSelectRange={(p, shown) => selectRange('local', p, shown)}
          onClearMarks={() => clearMarks('local')}
          onOpenFile={(e) => void openFile('local', e)}
          dropPlan={(source, dir, copy) => planDrop('local', source, dir, copy)}
          onDropped={(dropped, dir, copy) => dropInto('local', dropped, dir, copy)}
          onEntryContextMenu={(e, event) => openEntryContextMenu('local', e, event)}
          onEmptyContextMenu={(event) => openEmptyContextMenu('local', event)}
          onPathContextMenu={(event) => openPathContextMenu('local', event)}
        >
          {#snippet toolbar()}
            {#if leftHost}
              <button
                type="button"
                class={toolBtn}
                title="Copy marked entries into the right folder"
                disabled={leftMarked.length === 0}
                onclick={() => leftToRight('copy')}
              >
                Copy
                <span class="inline-flex rotate-180"><Icon name="arrow-left" size={13} /></span>
              </button>
              <button
                type="button"
                class={toolBtn}
                title="Move marked entries into the right folder (drag, or Ctrl/Option-drag to copy)"
                disabled={leftMarked.length === 0}
                onclick={() => leftToRight('move')}
              >
                Move
                <span class="inline-flex rotate-180"><Icon name="arrow-left" size={13} /></span>
              </button>
            {:else}
              <button
                type="button"
                class={toolBtn}
                title="Upload marked files and folders to the remote directory"
                disabled={localUploads.length === 0}
                onclick={upload}
              >
                <Icon name="upload" size={13} />
                Upload
              </button>
              <button type="button" class={toolBtn} title="New folder" aria-label="New local folder" onclick={() => openPrompt('mkdir', 'local')}>
                <Icon name="plus" size={13} />
              </button>
              <button
                type="button"
                class={toolBtn}
                title="Rename the marked entry"
                aria-label="Rename local entry"
                disabled={localUploads.length !== 1}
                onclick={() => openPrompt('rename', 'local')}
              >
                <Icon name="edit" size={13} />
              </button>
              <button
                type="button"
                class={toolBtn}
                title="Move marked entries to the trash"
                aria-label="Move marked local entries to the trash"
                disabled={localUploads.length === 0}
                onclick={trashLocal}
              >
                <Icon name="trash" size={13} />
              </button>
            {/if}
            <button
              type="button"
              class={toolBtn}
              title="Refresh"
              aria-label="Refresh left"
              onclick={() => refreshLeft(leftPane.path)}
            >
              <Icon name="refresh" size={13} />
            </button>
          {/snippet}
          {#snippet pathBar()}
            <PathBar
              path={leftPane.path}
              subfolders={subfoldersOf(leftPane)}
              recent={leftHost ? recentPaths.host : recentPaths.local}
              shortcuts={favoritesOn(leftHost)}
              sources={[
                { label: 'This computer', active: !leftHost, onSelect: () => void setLeftHost(false) },
                { label: session.hostName, active: leftHost, onSelect: () => void setLeftHost(true) }
              ]}
              onGo={(path) => goTo('local', path)}
              onToggleFavorite={() => toggleFavorite(leftHost, leftPane.path)}
              onShortcutContextMenu={(id, event) => {
                const bookmark = $sftpBookmarks.find((b) => b.id === id);
                if (bookmark) openBookmarkContextMenu(bookmark, event);
              }}
              onContextMenu={(event) => openPathContextMenu('local', event)}
            />
          {/snippet}
        </SftpPane>
      {/if}

      <SftpPane
        title={session.hostName}
        side="remote"
        pane={view.remote}
        onNavigate={(e) => navigate('remote', e)}
        onGoTo={(path) => goTo('remote', path)}
        onToggleMark={(p) => toggleMark('remote', p)}
        onSelectOnly={(p) => selectOnly('remote', p)}
        onSelectRange={(p, shown) => selectRange('remote', p, shown)}
        onShownChange={(shown) => keepMarks('remote', shown)}
        showOwner
        onClearMarks={() => clearMarks('remote')}
        onOpenFile={(e) => void openFile('remote', e)}
        dropPlan={(source, dir, copy) => planDrop('remote', source, dir, copy)}
        onDropped={(dropped, dir, copy) => dropInto('remote', dropped, dir, copy)}
        onEntryContextMenu={(e, event) => openEntryContextMenu('remote', e, event)}
        onEmptyContextMenu={(event) => openEmptyContextMenu('remote', event)}
        onPathContextMenu={(event) => openPathContextMenu('remote', event)}
      >
        {#snippet pathBar()}
          <PathBar
            path={view.remote.path}
            subfolders={subfoldersOf(view.remote)}
            recent={recentPaths.host}
            shortcuts={favoritesOn(true)}
            onGo={(path) => goTo('remote', path)}
            onToggleFavorite={() => toggleFavorite(true, view.remote.path)}
            onShortcutContextMenu={(id, event) => {
              const bookmark = $sftpBookmarks.find((b) => b.id === id);
              if (bookmark) openBookmarkContextMenu(bookmark, event);
            }}
            onContextMenu={(event) => openPathContextMenu('remote', event)}
          />
        {/snippet}
        {#snippet toolbar()}
          {#if leftHost}
            <button
              type="button"
              class={toolBtn}
              title="Move marked entries into the left folder (drag, or Ctrl/Option-drag to copy)"
              disabled={remoteMarked.length === 0 || hideLocal}
              onclick={() => rightToLeft('move')}
            >
              <Icon name="arrow-left" size={13} />
              Move
            </button>
            <button
              type="button"
              class={toolBtn}
              title="Copy marked entries into the left folder"
              disabled={remoteMarked.length === 0 || hideLocal}
              onclick={() => rightToLeft('copy')}
            >
              <Icon name="arrow-left" size={13} />
              Copy
            </button>
          {:else}
            <button
              type="button"
              class={toolBtn}
              title="Download marked files and folders to the local directory"
              disabled={remoteDownloads.length === 0}
              onclick={download}
            >
              <Icon name="download" size={13} />
              Download
            </button>
          {/if}
          <button type="button" class={toolBtn} title="New folder" onclick={() => openPrompt('mkdir')}>
            <Icon name="plus" size={13} />
            Folder
          </button>
          <button
            type="button"
            class={toolBtn}
            title="Rename the marked entry"
            disabled={!singleRemoteMark}
            onclick={() => openPrompt('rename')}
          >
            <Icon name="edit" size={13} />
          </button>
          <button
            type="button"
            class={toolBtn}
            title="Delete marked entries"
            aria-label="Delete marked entries"
            disabled={remoteMarked.length === 0}
            onclick={() => (deleteConfirm = true)}
          >
            <Icon name="trash" size={13} />
          </button>
          <button
            type="button"
            class={toolBtn}
            title="Refresh"
            aria-label="Refresh remote"
            onclick={() => refreshRemote(view.remote.path)}
          >
            <Icon name="refresh" size={13} />
          </button>
          <button
            type="button"
            class={toolBtn}
            title={hideLocal ? 'Show local files' : 'Hide local files'}
            aria-label={hideLocal ? 'Show local files' : 'Hide local files'}
            aria-pressed={hideLocal}
            onclick={() => (hideLocal = !hideLocal)}
          >
            <Icon name={hideLocal ? 'eye-off' : 'eye'} size={13} />
          </button>
          <button
            type="button"
            class={toolBtn}
            title={showTerminal ? 'Hide terminal' : 'Open a terminal here'}
            aria-label={showTerminal ? 'Hide terminal' : 'Open a terminal here'}
            aria-pressed={showTerminal}
            onclick={() => (showTerminal = !showTerminal)}
          >
            <Icon name="terminal" size={13} />
          </button>
        {/snippet}
      </SftpPane>
    </div>

    {#if transfer}
      <div class="shrink-0 border-t border-default px-4 py-2.5" aria-label="transfer progress">
        <div class="flex items-center justify-between gap-3 text-xs text-muted">
          <span class="min-w-0 truncate">
            {transfer.kind === 'upload' ? 'Uploading' : 'Downloading'}
            <span class="font-mono text-fg">{transfer.name}</span>
            {#if transfer.others > 0}
              <span>and {transfer.others} more</span>
            {/if}
          </span>
          <span class="flex shrink-0 items-center gap-2 tabular-nums">
            {formatBytes(transfer.done)}{transfer.total > 0
              ? ` / ${formatBytes(transfer.total)}`
              : ''}
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded-full border border-default px-2 py-0.5 text-xs text-muted transition hover:border-strong hover:text-fg
                focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              title="Stop all transfers"
              onclick={cancelTransfers}
            >
              <Icon name="stop" size={11} />
              Cancel
            </button>
          </span>
        </div>
        <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-inset">
          <div
            class="h-full rounded-full bg-accent transition-[width]"
            style="width: {transferPercent(transfer.done, transfer.total)}%"
          ></div>
        </div>
      </div>
    {:else if view.error}
      <!-- A failed action — kept clearly visible (tinted, with an icon) until dismissed
           or the next action starts. Lack of rights gets the sudo dialog instead. -->
      <div
        class="flex shrink-0 items-start gap-2.5 border-t border-[color-mix(in_srgb,var(--status-crit)_40%,transparent)] bg-[color-mix(in_srgb,var(--status-crit)_12%,transparent)] px-4 py-2.5 text-sm text-status-crit"
        role="alert"
      >
        <span class="mt-0.5 shrink-0"><Icon name="shield" size={14} /></span>
        <span class="min-w-0 flex-1 select-text break-words">{view.error}</span>
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded-md transition hover:bg-[color-mix(in_srgb,var(--status-crit)_20%,transparent)]"
          title="Dismiss"
          aria-label="Dismiss"
          onclick={() => backendId != null && sftp.clearError(backendId)}
        >
          <Icon name="close" size={12} />
        </button>
      </div>
    {/if}

    {#if showTerminal}
      <div class="relative shrink-0 border-t border-default" style="height: {terminalHeight}px">
        <!-- The drag handle: straddles the border so a small mouse-down there always
             hits it rather than the panes above. -->
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal"
          class="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
          onpointerdown={startTerminalResize}
        ></div>
        <div class="flex items-center justify-between border-b border-default px-3 py-1.5">
          <span class="min-w-0 truncate font-mono text-xs text-muted" title={view.remote.path}>
            {session.hostName} · {view.remote.path}
          </span>
          <button
            type="button"
            class={toolBtn}
            title="Close terminal"
            aria-label="Close terminal"
            onclick={() => (showTerminal = false)}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
        <div class="h-[calc(100%-2.25rem)]">
          <!-- Not keyed on view.remote.path: the drawer only reads `cwd` once, at
               open, to run its initial `cd` (see SftpTerminalDrawer's doc comment) —
               remounting on every later navigation would kill whatever the user is
               running in there each time they browse a different folder. -->
          <SftpTerminalDrawer bind:this={terminalDrawer} hostName={session.hostName} cwd={view.remote.path} />
        </div>
      </div>
    {/if}
  {/if}
</div>

{#if active && contextMenu}
  <ContextMenu
    x={contextMenu.x}
    y={contextMenu.y}
    items={contextMenu.items}
    onClose={() => (contextMenu = null)}
  />
{/if}

{#if active && prompt}
  {@const promptText = {
    mkdir: { title: 'New folder', field: 'Folder name', submit: 'Create' },
    file: { title: 'New file', field: 'File name', submit: 'Create' },
    rename: { title: `Rename ${prompt.target?.name ?? ''}`, field: 'New name', submit: 'Rename' },
    compress: {
      title: prompt.entries?.length === 1 ? `Compress “${prompt.entries[0].name}”` : `Compress ${prompt.entries?.length ?? 0} items`,
      field: 'Archive name',
      submit: 'Compress'
    }
  }[prompt.kind]}
  <Modal label={promptText.title} onClose={() => (prompt = null)}>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submitPrompt();
      }}
    >
      <header class="border-b border-default px-5 py-3.5">
        <h2 class="text-sm font-semibold">{promptText.title}</h2>
        {#if prompt.kind === 'compress'}
          <p class="mt-1 text-xs text-faint">A gzipped tar archive, made on {session.hostName} in this folder.</p>
        {:else if prompt.side === 'local'}
          <p class="mt-1 text-xs text-faint">On this computer</p>
        {/if}
      </header>
      <div class="px-5 py-4">
        <!-- svelte-ignore a11y_autofocus -->
        <input
          autofocus
          bind:value={prompt.value}
          class={field}
          placeholder={promptText.field}
          aria-label={promptText.field}
        />
      </div>
      <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
        <button
          type="button"
          class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={() => (prompt = null)}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg transition hover:opacity-90 disabled:opacity-50"
          disabled={!prompt.value.trim()}
        >
          {promptText.submit}
        </button>
      </footer>
    </form>
  </Modal>
{/if}

{#if active && bookmarkForm}
  <Modal label="Edit favorite" onClose={() => (bookmarkForm = null)}>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submitBookmarkForm();
      }}
    >
      <header class="border-b border-default px-5 py-3.5">
        <h2 class="text-sm font-semibold">Edit favorite</h2>
      </header>
      <div class="space-y-3 px-5 py-4">
        <label class="block space-y-1">
          <span class="text-xs text-muted">Name</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input autofocus bind:value={bookmarkForm.name} class={field} placeholder="Downloads" />
        </label>
        <label class="block space-y-1">
          <span class="text-xs text-muted">{bookmarkForm.host ? `Folder on ${bookmarkForm.host}` : 'Local folder'}</span>
          <input bind:value={bookmarkForm.path} class="{field} font-mono" placeholder="/home/me/Downloads" />
        </label>
        {#if !bookmarkForm.host}
        <div class="flex items-center justify-between gap-3">
          <span class="text-sm">
            Open SFTP tabs here
            <span class="block text-xs text-faint">The local side starts in this folder instead of home.</span>
          </span>
          <Switch bind:checked={bookmarkForm.isDefault} label="Open SFTP tabs here" />
        </div>
        {/if}
      </div>
      <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
        <button
          type="button"
          class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={() => (bookmarkForm = null)}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg transition hover:opacity-90 disabled:opacity-50"
          disabled={!bookmarkForm.name.trim() || !bookmarkForm.path.trim()}
        >
          Save
        </button>
      </footer>
    </form>
  </Modal>
{/if}

{#if active && view?.preview}
  <Modal label="File preview" onClose={closePreview}>
    <header class="border-b border-default px-5 py-3.5">
      <h2 class="truncate font-mono text-xs text-muted" title={view.preview.path}>
        {view.preview.path}
      </h2>
    </header>
    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <p class="mb-3 text-xs text-faint">
        Read-only — too large or not a text type the editor opens.
      </p>
      {#if view.preview.content.length === 0}
        <p class="text-sm text-faint">Empty file.</p>
      {:else}
        <pre class="select-text whitespace-pre-wrap break-words font-mono text-xs text-fg">{view.preview
            .content}</pre>
      {/if}
    </div>
    <footer class="flex justify-end border-t border-default px-5 py-3">
      <button
        type="button"
        class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
        onclick={closePreview}
      >
        Close
      </button>
    </footer>
  </Modal>
{/if}

{#if active && fileEditor}
  <FileEditor
    path={fileEditor.path}
    language={fileEditor.language}
    initialContent={fileEditor.content}
    onSave={saveEditor}
    onClose={closeEditor}
  />
{/if}

{#if active && fileAutomationRun}
  <AutomationRunDialog
    automation={fileAutomationRun.automation}
    initialValues={fileAutomationRun.initialValues}
    onRun={(values) => {
      const name = fileAutomationRun?.automation.name;
      fileAutomationRun = null;
      if (name) void runAutomationNow(name, values);
    }}
    onCancel={() => (fileAutomationRun = null)}
  />
{/if}

{#if active && deleteConfirm}
  {@const count = remoteMarked.length}
  <Modal label="Delete" onClose={() => (deleteConfirm = false)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">
        Delete {count > 1 ? `${count} items` : `“${remoteMarked[0]?.name}”`}?
      </h2>
      <p class="text-sm text-muted">
        This removes {count > 1 ? 'them' : 'it'} from {session.hostName}{remoteMarked.some((e) => e.isDir)
          ? ', folders with everything in them'
          : ''}. There's no undo.
      </p>
      <div class="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onclick={() => (deleteConfirm = false)}>Cancel</Button>
        <Button variant="primary" onclick={confirmRemove}>Delete</Button>
      </div>
    </div>
  </Modal>
{/if}

{#if active && overwriteAsk}
  {@const ask = overwriteAsk}
  <Modal label="Replace existing" onClose={() => (overwriteAsk = null)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">
        {ask.existing.length > 1 ? `${ask.existing.length} items are already there` : `“${ask.existing[0]}” is already there`}
      </h2>
      <p class="text-sm text-muted">
        {ask.kind === 'upload' ? `In ${ask.destDir} on ${session.hostName}` : `In ${ask.destDir} on this computer`}. Overwriting
        replaces files with the same name; a folder already there is merged into.
      </p>
      {#if ask.existing.length > 1}
        <ul class="max-h-32 overflow-y-auto rounded-md bg-surface-inset px-3 py-2 font-mono text-xs text-muted">
          {#each ask.existing as name (name)}<li class="truncate">{name}</li>{/each}
        </ul>
      {/if}
      <div class="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onclick={() => (overwriteAsk = null)}>Cancel</Button>
        {#if ask.entries.length > ask.existing.length}
          <Button variant="ghost" onclick={() => answerOverwrite('skip')}>Skip existing</Button>
        {/if}
        <Button variant="primary" onclick={() => answerOverwrite('overwrite')}>Overwrite</Button>
      </div>
    </div>
  </Modal>
{/if}

{#if active && chmodForm}
  {@const form = chmodForm}
  {@const valid = parseOctalMode(form.text) !== undefined}
  <Modal label="Permissions" onClose={() => (chmodForm = null)}>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submitChmod();
      }}
    >
      <header class="border-b border-default px-5 py-3.5">
        <h2 class="text-sm font-semibold">
          Permissions of {form.entries.length > 1 ? `${form.entries.length} items` : `“${form.entries[0].name}”`}
        </h2>
        {#if form.entries.length > 1}
          <p class="mt-1 text-xs text-faint">All of them get the same mode. Folders' contents are left as they are.</p>
        {/if}
      </header>
      <div class="space-y-4 px-5 py-4">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-xs text-faint">
              <th class="pb-1 text-left font-normal"></th>
              <th class="pb-1 font-normal">Read</th>
              <th class="pb-1 font-normal">Write</th>
              <th class="pb-1 font-normal">Execute</th>
            </tr>
          </thead>
          <tbody>
            {#each [['Owner', 6], ['Group', 3], ['Others', 0]] as const as [who, shift] (who)}
              <tr>
                <td class="py-1 text-muted">{who}</td>
                {#each [4, 2, 1] as const as bit (bit)}
                  {@const flag = bit << shift}
                  <td class="py-1 text-center">
                    <input
                      type="checkbox"
                      class="h-4 w-4 accent-current"
                      aria-label="{who} {bit === 4 ? 'read' : bit === 2 ? 'write' : 'execute'}"
                      checked={(form.mode & flag) !== 0}
                      onchange={() => toggleModeBit(flag)}
                    />
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
        <label class="flex items-center gap-3">
          <span class="text-xs text-muted">Octal</span>
          <input
            value={form.text}
            oninput={(event) => typeMode(event.currentTarget.value)}
            class="w-24 rounded-lg bg-surface-inset px-3 py-2 font-mono text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
            aria-label="Octal mode"
            aria-invalid={!valid}
          />
          <span class="whitespace-nowrap font-mono text-xs text-faint">{formatMode(form.mode)}</span>
        </label>
      </div>
      <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
        <button
          type="button"
          class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={() => (chmodForm = null)}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg transition hover:opacity-90 disabled:opacity-50"
          disabled={!valid}
        >
          Apply
        </button>
      </footer>
    </form>
  </Modal>
{/if}
