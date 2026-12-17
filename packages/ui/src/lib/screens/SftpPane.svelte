<script lang="ts">
  // One side of the dual-pane SFTP browser (tech-gui.md §3.2): a current-path header
  // with a parent-supplied toolbar, then the entry list. A plain click on a directory
  // navigates straight into it (and on a file, selects it — a file has nothing to
  // "open" on a single click); ctrl/cmd-click toggles the clicked entry into the
  // selection without navigating, and shift-click selects the range from the last
  // touched entry — both work the same on files and directories, so a batch of folders
  // can still be marked for delete/download. A double-click (or Enter) opens the
  // clicked entry either way (a file opens — in the editor if `fileEdit.ts` allows it,
  // else a read-only preview, the parent's call via `onOpenFile`; navigating a
  // directory again is a harmless no-op there). The leading checkbox stays as an
  // explicit, always-additive toggle for touch/trackpad use. Right-click opens a
  // context menu with the equivalent actions; the parent owns building and positioning
  // it. Semantic tokens only (§5.1).
  import type { Snippet } from 'svelte';
  import { Icon } from '$lib/theme';
  import { theme } from '$lib/stores/theme';
  import { fileIconUrl } from './fileIcons';
  import type { FileEntryDto } from '$lib/bindings';
  import { formatBytes, type Pane } from '$lib/stores/sftp';
  import { listWindow, WINDOW_ABOVE } from './listWindow';
  import { DEFAULT_VIEW, formatMode, formatMtime, visibleEntries, type ListView, type SortKey } from './sftpListView';
  import { dragSource, dropZone, type DragSide, type DragSource, type DropHover, type DropPlan, type Dropped } from './sftpDrag';

  let {
    title,
    side,
    pane,
    onNavigate,
    onToggleMark,
    onSelectOnly,
    onSelectRange,
    onClearMarks,
    onOpenFile,
    dropPlan,
    onDropped,
    onEntryContextMenu,
    onEmptyContextMenu,
    onPathContextMenu,
    onShownChange,
    showOwner = false,
    toolbar,
    subheader,
    pathBar
  }: {
    title: string;
    /** Which pane this is, for what its drags say they come from. */
    side: DragSide;
    pane: Pane;
    onNavigate: (entry: FileEntryDto) => void;
    onToggleMark: (path: string) => void;
    onSelectOnly: (path: string) => void;
    /** `shown`: the paths in the order the pane shows them, for the range to run over. */
    onSelectRange: (path: string, shown: string[]) => void;
    onClearMarks: () => void;
    onOpenFile: (entry: FileEntryDto) => void;
    /** What a drop of `source` into `dir` (this pane's folder, or a folder in it) would
     *  do, or null when it can't be done there. `copy`: Ctrl/Option is held. */
    dropPlan: (source: DragSource, dir: string, copy: boolean) => DropPlan | null;
    onDropped: (dropped: Dropped, dir: string, copy: boolean) => void;
    onEntryContextMenu: (entry: FileEntryDto, event: MouseEvent) => void;
    onEmptyContextMenu: (event: MouseEvent) => void;
    /** Right-click on the current-path line (copy / paste / set as default). */
    onPathContextMenu?: (event: MouseEvent) => void;
    /** The filter or the hidden-files switch changed what is shown (these paths): marks
     *  on entries no longer shown should go, so no action reaches what can't be seen. */
    onShownChange?: (shown: string[]) => void;
    /** An owner column — the server's listing has one, this computer's doesn't. */
    showOwner?: boolean;
    toolbar?: Snippet;
    /** Under the path line. */
    subheader?: Snippet;
    /** In place of the plain path line: one that can be clicked to go elsewhere. */
    pathBar?: Snippet;
  } = $props();

  // Where a drag over this list would land (the list's folder, or a folder row in it),
  // and the entries this pane is dragging away, shown faded.
  let dropHover = $state<DropHover | null>(null);
  let dragging = $state<Set<string> | null>(null);
  const dropIcons = { upload: 'upload', download: 'download', move: 'folder', copy: 'copy' } as const;

  /** A row drags the whole selection when it's part of it, else itself alone. */
  function dragList(entry: FileEntryDto): FileEntryDto[] | null {
    if (entry.name === '..') return null;
    if (!pane.marked.has(entry.path)) return [entry];
    return shown.filter((e) => e.name !== '..' && pane.marked.has(e.path));
  }

  // How the listing is shown: sorted by a column, filtered by name, dot files or not.
  // Per pane and per tab; only whether dot files show is remembered for next time.
  const HIDDEN_KEY = 'remoty-sftp-show-hidden';
  let listView = $state<ListView>({ ...DEFAULT_VIEW, showHidden: localStorage.getItem(HIDDEN_KEY) !== 'false' });
  const shown = $derived(visibleEntries(pane.entries, listView));

  function sortBy(key: SortKey): void {
    listView = listView.sort === key ? { ...listView, descending: !listView.descending } : { ...listView, sort: key, descending: false };
  }

  function setFilter(filter: string): void {
    listView = { ...listView, filter };
    onShownChange?.(visibleEntries(pane.entries, listView).map((e) => e.path));
  }

  function toggleHidden(): void {
    listView = { ...listView, showHidden: !listView.showHidden };
    localStorage.setItem(HIDDEN_KEY, String(listView.showHidden));
    onShownChange?.(visibleEntries(pane.entries, listView).map((e) => e.path));
  }

  // Which columns fit: the name keeps the room it needs, the rest come in as the pane
  // gets wider (two panes side by side leave each little).
  let width = $state(0);
  const showMtime = $derived(width >= 420);
  const showMode = $derived(width >= 560);
  const showOwnerCol = $derived(showOwner && width >= 680);

  function open(entry: FileEntryDto): void {
    if (entry.isDir) onNavigate(entry);
    else onOpenFile(entry);
  }

  function click(entry: FileEntryDto, event: MouseEvent): void {
    if (event.shiftKey) onSelectRange(entry.path, shown.map((e) => e.path));
    else if (event.ctrlKey || event.metaKey) onToggleMark(entry.path);
    else if (entry.isDir) onNavigate(entry);
    else onSelectOnly(entry.path);
  }

  function keydown(entry: FileEntryDto, event: KeyboardEvent): void {
    // Enter opens, matching every OS file manager; Space still selects via the button's
    // native click activation.
    if (event.key === 'Enter') {
      event.preventDefault();
      open(entry);
    }
  }

  // A long listing renders only the rows in view (see listWindow.ts); the rest of the
  // scroll height is padding. Row pitch is measured off the rendered rows rather than
  // assumed, so it stays right under any font size or zoom.
  let list = $state<HTMLUListElement | undefined>();
  let scrollTop = $state(0);
  let viewport = $state(0);
  let listTop = $state(0);
  let rowStride = $state(34);
  const windowed = $derived(shown.length > WINDOW_ABOVE);
  const range = $derived(
    windowed
      ? listWindow(shown.length, rowStride, scrollTop - listTop, viewport)
      : { start: 0, end: shown.length }
  );
  const rows = $derived(windowed ? shown.slice(range.start, range.end) : shown);

  $effect(() => {
    if (!windowed || !list) return;
    void range;
    listTop = list.offsetTop;
    const [a, b] = list.children;
    if (a instanceof HTMLElement && b instanceof HTMLElement) {
      const stride = b.offsetTop - a.offsetTop;
      if (stride > 0 && Math.abs(stride - rowStride) > 0.5) rowStride = stride;
    }
  });

  const rowBase =
    'flex w-full min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-sm transition ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<section aria-label={title} class="flex min-h-0 min-w-0 flex-1 flex-col" bind:clientWidth={width}>
  <header class="shrink-0 border-b border-default px-3 py-2.5">
    <div class="flex items-center justify-between gap-2">
      <h2
        title={title}
        class="truncate text-xs font-semibold uppercase tracking-[0.14em] text-muted"
      >
        {title}
      </h2>
      <div class="flex shrink-0 items-center gap-1">
        {@render toolbar?.()}
      </div>
    </div>
    {#if pathBar}
      {@render pathBar()}
    {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -- a right-click shortcut only;
         the default path can also be set from the host form. -->
    <div
      class="mt-1 truncate font-mono text-xs text-faint"
      title={pane.path}
      data-testid="pane-path"
      oncontextmenu={(event) => {
        if (!onPathContextMenu) return;
        event.preventDefault();
        onPathContextMenu(event);
      }}
    >
      {pane.path || '—'}
    </div>
    {/if}
    {@render subheader?.()}
    <div class="mt-2 flex items-center gap-1.5">
      <label class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-surface-inset px-2 py-1 text-faint focus-within:ring-2 focus-within:ring-focus">
        <Icon name="search" size={12} />
        <input
          type="search"
          value={listView.filter}
          oninput={(event) => setFilter(event.currentTarget.value)}
          onkeydown={(event) => {
            if (event.key === 'Escape' && listView.filter) {
              event.stopPropagation();
              setFilter('');
            }
          }}
          placeholder="Filter"
          aria-label="Filter {title}"
          class="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-faint"
        />
      </label>
      <!-- ".*" rather than an eye: the toolbar's eye already shows/hides the local pane. -->
      <button
        type="button"
        class="h-6 shrink-0 rounded-md px-1.5 font-mono text-xs transition hover:bg-surface-inset hover:text-fg
          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
          {listView.showHidden ? 'text-fg' : 'text-faint line-through'}"
        title={listView.showHidden ? 'Hidden files are shown — click to hide them' : 'Hidden files are hidden — click to show them'}
        aria-label="Show hidden files"
        aria-pressed={listView.showHidden}
        onclick={toggleHidden}
      >
        .*
      </button>
    </div>
  </header>

  <!-- Column headers: a click sorts by the column, a second click turns the order. -->
  <div class="flex shrink-0 items-center gap-2 border-b border-default py-1 pl-9 pr-3.5 text-[11px] text-faint">
    {#snippet column(key: SortKey, label: string, cls: string)}
      <button
        type="button"
        class="{cls} flex items-center gap-0.5 rounded transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
          {listView.sort === key ? 'text-fg' : ''}"
        aria-label="Sort by {label}"
        aria-pressed={listView.sort === key}
        onclick={() => sortBy(key)}
      >
        {label}{#if listView.sort === key}<span aria-hidden="true">{listView.descending ? '↓' : '↑'}</span>{/if}
      </button>
    {/snippet}
    {@render column('name', 'Name', 'min-w-0 flex-1 text-left')}
    {@render column('size', 'Size', 'w-16 shrink-0 justify-end')}
    {#if showMtime}{@render column('mtime', 'Modified', 'w-28 shrink-0 justify-end')}{/if}
    {#if showMode}{@render column('mode', 'Permissions', 'w-20 shrink-0 justify-end')}{/if}
    {#if showOwnerCol}{@render column('owner', 'Owner', 'w-20 shrink-0 justify-end')}{/if}
  </div>

  <!-- The click/contextmenu handlers here are a deselect-empty-space convenience, not
       the only way to change selection (clicking a different entry already replaces
       it), and this region carries no tabindex — so there's no keyboard-reachable
       interaction to lose. -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    role="region"
    aria-label="{title} file list"
    class="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 py-1.5 transition-colors
      {dropHover && !dropHover.row ? 'bg-accent/10 ring-2 ring-inset ring-accent' : ''}"
    data-testid="drop-zone"
    data-drop-target={dropHover ? (dropHover.row ? 'row' : 'pane') : undefined}
    bind:clientHeight={viewport}
    onscroll={(event) => (scrollTop = event.currentTarget.scrollTop)}
    {@attach dropZone({
      dir: () => pane.path,
      plan: (source, dir, copy) => dropPlan(source, dir, copy),
      drop: (dropped, dir, copy) => onDropped(dropped, dir, copy),
      hover: (hover) => (dropHover = hover)
    })}
    onclick={(event) => {
      if (event.currentTarget === event.target) onClearMarks();
    }}
    oncontextmenu={(event) => {
      if (event.currentTarget === event.target) {
        event.preventDefault();
        onEmptyContextMenu(event);
      }
    }}
  >
    {#if pane.error}
      <p class="px-2 py-6 text-center text-sm text-status-crit">{pane.error}</p>
    {:else if pane.loading && pane.entries.length === 0}
      <p class="px-2 py-6 text-center text-sm text-faint">Loading…</p>
    {:else if pane.entries.length === 0}
      <p class="px-2 py-6 text-center text-sm text-faint">Empty directory</p>
    {:else if shown.length === 0}
      <p class="px-2 py-6 text-center text-sm text-faint">Nothing matches</p>
    {:else}
      <!-- The row gap (space-y-0.5) is part of the measured stride, so the padding that
           stands in for unrendered rows is exact: n rows = n strides. -->
      <ul
        bind:this={list}
        class="space-y-0.5"
        style={windowed
          ? `padding-top: ${range.start * rowStride}px; padding-bottom: ${(shown.length - range.end) * rowStride}px`
          : undefined}
      >
        {#each rows as entry, i (range.start + i)}
          {@const isParent = entry.name === '..'}
          {@const marked = pane.marked.has(entry.path)}
          {@const dropHere = dropHover?.row === true && dropHover.dir === entry.path}
          <li
            class="flex items-center gap-1.5 {dragging?.has(entry.path) ? 'opacity-50' : ''}"
            data-drop-dir={entry.isDir ? entry.path : undefined}
            oncontextmenu={(event) => {
              if (isParent) return;
              event.preventDefault();
              event.stopPropagation();
              // Right-clicking an entry outside the current selection replaces it (so the
              // menu always acts on what's under the cursor); right-clicking inside an
              // existing multi-selection keeps it, so the menu can act on the whole batch.
              if (!marked) onSelectOnly(entry.path);
              onEntryContextMenu(entry, event);
            }}
          >
            {#if isParent}
              <span class="h-4 w-4 shrink-0"></span>
            {:else}
              <button
                type="button"
                role="checkbox"
                aria-checked={marked}
                aria-label="Mark {entry.name}"
                class="grid h-4 w-4 shrink-0 place-items-center rounded border transition
                  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
                  {marked ? 'border-accent bg-accent text-accent-fg' : 'border-strong text-transparent'}"
                onclick={() => onToggleMark(entry.path)}
              >
                {#if marked}<Icon name="check" size={11} />{/if}
              </button>
            {/if}
            <button
              type="button"
              class="{rowBase} {dropHere
                ? 'bg-accent/25 text-fg ring-2 ring-inset ring-accent'
                : marked
                  ? 'bg-accent/15 text-fg'
                  : 'text-muted hover:bg-surface-inset hover:text-fg'}"
              title={entry.name}
              draggable={!isParent}
              {@attach dragSource(side, () => dragList(entry), (list) => (dragging = list ? new Set(list.map((e) => e.path)) : null))}
              onclick={(event) => (isParent ? onNavigate(entry) : click(entry, event))}
              ondblclick={() => open(entry)}
              onkeydown={(event) => keydown(entry, event)}
            >
              {#if isParent}
                <Icon name="arrow-left" size={15} />
              {:else}
                <!-- File-type icons come from the vscode-icons set as plain images, so
                     they keep their own colours instead of inheriting a theme token
                     like the app's line icons do. -->
                <img
                  src={fileIconUrl(entry.name, entry.isDir, $theme)}
                  alt=""
                  aria-hidden="true"
                  class="h-[15px] w-[15px] shrink-0"
                  draggable="false"
                />
              {/if}
              <span class="min-w-0 flex-1 truncate {entry.isDir ? 'font-medium text-fg' : ''}">
                {entry.name}
              </span>
              <span class="w-16 shrink-0 text-right tabular-nums text-xs text-faint">{entry.isDir ? '' : formatBytes(entry.size)}</span>
              {#if showMtime}
                <span class="w-28 shrink-0 text-right tabular-nums text-xs text-faint">{isParent ? '' : formatMtime(entry.mtime)}</span>
              {/if}
              {#if showMode}
                <span class="w-20 shrink-0 text-right font-mono text-[11px] text-faint">{isParent ? '' : formatMode(entry.mode)}</span>
              {/if}
              {#if showOwnerCol}
                <span class="w-20 shrink-0 truncate text-right text-xs text-faint" title={entry.owner}>{isParent ? '' : (entry.owner ?? '')}</span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if dropHover}
      <!-- What letting go does, pinned to the bottom of the list while it scrolls. Not a
           drop target itself, so the row under it still is. -->
      <div class="pointer-events-none sticky bottom-0 mt-auto flex justify-center pt-2">
        <span
          class="flex max-w-full items-center gap-1.5 truncate rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-fg shadow-lg"
          data-testid="drop-label"
        >
          <Icon name={dropIcons[dropHover.action]} size={12} />
          <span class="truncate">{dropHover.label}</span>
        </span>
      </div>
    {/if}
  </div>
</section>
