// Drag and drop for the SFTP panes, on the browser's native drag events, as two Svelte
// attachments: `dragSource` on an entry row, `dropZone` on a pane's file list.
//
// A drag carries its entries in the drag data (our own type, plus their paths as
// text) so the platform's drag always has something to carry — Chromium can end a
// drag that carries nothing before any drop. The data can't be read until the drop,
// though, so what is being dragged is also kept here, for the drop zones to say,
// while the pointer is still over them, what a drop would do.
//
// A drop zone takes the pane's folder, or the folder row under the pointer (a row
// marked with `data-drop-dir`): a drop there goes into that folder. Files dragged in
// from the system's file manager are taken too, where the pane allows them.
import type { Attachment } from 'svelte/attachments';
import type { FileEntryDto } from '$lib/bindings';

export type DragSide = 'local' | 'remote';

/** The drag's own data type, so a drop can tell our drags from anything else. */
export const SFTP_DRAG_TYPE = 'application/x-remoty-sftp';

/** What a drag holds: entries from one of the panes, or files from outside the app. */
export type DragSource = { kind: 'entries'; from: DragSide; entries: FileEntryDto[] } | { kind: 'files' };

/** The same at the drop, when the outside files' paths can finally be read. */
export type Dropped = { kind: 'entries'; from: DragSide; entries: FileEntryDto[] } | { kind: 'files'; paths: string[] };

/** What a drop would do: the cursor it gets, and the words that say so. */
export interface DropPlan {
  effect: 'copy' | 'move';
  /** Which action the label's icon shows. */
  action: 'upload' | 'download' | 'move' | 'copy';
  label: string;
}

/** Where a drop would land and what it would do, while the pointer is over a zone. */
export interface DropHover extends DropPlan {
  dir: string;
  /** Onto a folder row, rather than the pane's own folder. */
  row: boolean;
}

let current: { from: DragSide; entries: FileEntryDto[] } | null = null;

/** Ctrl (Option on macOS, as in Finder) held copies instead of moving. */
export function wantsCopy(event: DragEvent): boolean {
  return event.ctrlKey || event.altKey;
}

/** The small label that follows the pointer: the entry's name, or how many. */
function dragImage(entries: FileEntryDto[]): HTMLElement {
  const el = document.createElement('div');
  el.textContent = entries.length === 1 ? entries[0].name : `${entries.length} items`;
  el.className =
    'pointer-events-none fixed -left-[1000px] -top-[1000px] max-w-64 truncate rounded-md bg-accent px-2 py-1 ' +
    'text-xs font-medium text-accent-fg shadow-lg';
  document.body.append(el);
  return el;
}

/**
 * Makes a row draggable. `entries` is asked at the start of each drag (null: this row
 * doesn't drag), so it can take the whole selection when the row is part of it.
 */
export function dragSource(
  from: DragSide,
  entries: () => FileEntryDto[] | null,
  onChange?: (dragging: FileEntryDto[] | null) => void
): Attachment<HTMLElement> {
  return (node) => {
    const start = (event: DragEvent): void => {
      const list = entries();
      const data = event.dataTransfer;
      if (!list || list.length === 0 || !data) {
        event.preventDefault();
        return;
      }
      current = { from, entries: list };
      data.effectAllowed = 'copyMove';
      data.setData(SFTP_DRAG_TYPE, JSON.stringify({ from, paths: list.map((e) => e.path) }));
      data.setData('text/plain', list.map((e) => e.path).join('\n'));
      const image = dragImage(list);
      data.setDragImage(image, -12, -8);
      requestAnimationFrame(() => image.remove());
      onChange?.(list);
    };
    const end = (): void => {
      current = null;
      onChange?.(null);
    };
    node.addEventListener('dragstart', start);
    node.addEventListener('dragend', end);
    return () => {
      node.removeEventListener('dragstart', start);
      node.removeEventListener('dragend', end);
    };
  };
}

/** What is over a zone: one of our drags, outside files, or something else (null). */
function sourceOf(event: DragEvent): DragSource | null {
  const types = event.dataTransfer?.types ?? [];
  if (types.includes(SFTP_DRAG_TYPE)) return current ? { kind: 'entries', ...current } : null;
  if (types.includes('Files')) return { kind: 'files' };
  return null;
}

/** The absolute paths of files dropped from outside, through the preload bridge. */
function droppedPaths(event: DragEvent): string[] {
  const bridge = window.remoty;
  if (!bridge || !event.dataTransfer) return [];
  return Array.from(event.dataTransfer.files)
    .map((file) => {
      try {
        return bridge.getPathForFile(file);
      } catch {
        return '';
      }
    })
    .filter((path) => path !== '');
}

export interface DropZoneOptions {
  /** The pane's folder: where a drop lands when it isn't on a folder row. */
  dir: () => string;
  /** What a drop of `source` into `dir` would do, or null when it can't be done there. */
  plan: (source: DragSource, dir: string, copy: boolean) => DropPlan | null;
  drop: (dropped: Dropped, dir: string, copy: boolean) => void;
  /** The pointer came over the zone, moved to another target in it, or left (null). */
  hover: (hover: DropHover | null) => void;
}

/** Makes a pane's file list take drops, into its folder or the folder row under the pointer. */
export function dropZone(options: DropZoneOptions): Attachment<HTMLElement> {
  return (node) => {
    let shown: DropHover | null = null;
    // dragenter/dragleave fire for every child crossed; the zone is left when they even out.
    let depth = 0;

    const set = (hover: DropHover | null): void => {
      if (hover?.dir === shown?.dir && hover?.row === shown?.row && hover?.label === shown?.label) return;
      shown = hover;
      options.hover(hover);
    };

    const target = (event: DragEvent): { dir: string; row: boolean } => {
      const row = (event.target as Element | null)?.closest?.('[data-drop-dir]');
      const dir = row && node.contains(row) ? row.getAttribute('data-drop-dir') : null;
      return dir ? { dir, row: true } : { dir: options.dir(), row: false };
    };

    /** Where a drop would go and what it would do, or null when it can't happen. */
    const resolve = (event: DragEvent): DropHover | null => {
      const source = sourceOf(event);
      if (!source) return null;
      const copy = wantsCopy(event);
      const at = target(event);
      const plan = options.plan(source, at.dir, copy);
      if (plan) return { ...plan, ...at };
      // Onto a row that can't take it (the dragged folder itself, say): the pane's folder instead.
      if (!at.row) return null;
      const dir = options.dir();
      const fallback = options.plan(source, dir, copy);
      return fallback ? { ...fallback, dir, row: false } : null;
    };

    const enter = (event: DragEvent): void => {
      depth += 1;
      over(event);
    };
    const over = (event: DragEvent): void => {
      const hover = resolve(event);
      set(hover);
      if (!hover || !event.dataTransfer) return;
      event.preventDefault(); // takes the drop
      event.dataTransfer.dropEffect = hover.effect;
    };
    const leave = (): void => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) set(null);
    };
    const reset = (): void => {
      depth = 0;
      set(null);
    };
    const drop = (event: DragEvent): void => {
      const hover = resolve(event);
      reset();
      if (!hover) return;
      event.preventDefault();
      const copy = wantsCopy(event);
      if (current) {
        const dragged = current;
        current = null;
        options.drop({ kind: 'entries', ...dragged }, hover.dir, copy);
        return;
      }
      const paths = droppedPaths(event);
      if (paths.length > 0) options.drop({ kind: 'files', paths }, hover.dir, copy);
    };

    node.addEventListener('dragenter', enter);
    node.addEventListener('dragover', over);
    node.addEventListener('dragleave', leave);
    node.addEventListener('drop', drop);
    // A drag that ends anywhere else (Escape, or over another window) leaves nothing lit.
    window.addEventListener('dragend', reset);
    return () => {
      node.removeEventListener('dragenter', enter);
      node.removeEventListener('dragover', over);
      node.removeEventListener('dragleave', leave);
      node.removeEventListener('drop', drop);
      window.removeEventListener('dragend', reset);
    };
  };
}

/**
 * Keeps a drop that no zone took from doing the browser's default (opening a dropped
 * file in the window). Outside the zones the cursor says no drop.
 */
export function guardWindowDrops(): () => void {
  const over = (event: DragEvent): void => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };
  const drop = (event: DragEvent): void => event.preventDefault();
  window.addEventListener('dragover', over);
  window.addEventListener('drop', drop);
  return () => {
    window.removeEventListener('dragover', over);
    window.removeEventListener('drop', drop);
  };
}

/** The name a label shows for a folder: its last part, or the path itself at a root. */
export function folderName(dir: string): string {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : dir;
}

/** "notes.txt" or "3 items", for a label. */
export function itemsLabel(entries: FileEntryDto[] | undefined): string {
  if (!entries) return 'files';
  return entries.length === 1 ? entries[0].name : `${entries.length} items`;
}
