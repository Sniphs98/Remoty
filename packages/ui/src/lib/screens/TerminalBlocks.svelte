<script lang="ts">
  // Command blocks over a terminal tab (terminalBlocks.ts): a hairline between commands,
  // and on hover the block lights up with a small toolbar — copy the command or its
  // output, run it again, ask the AI about it. Drawn as a layer above the terminal's
  // canvas that lets the mouse through (selection, scrolling and mouse reporting stay
  // the terminal's); only the toolbar takes clicks.
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import { Icon } from '$lib/theme';
  import type { EngineTerminal } from './terminalEngine';
  import type { BlockTracker, CommandBlock } from './terminalBlocks';

  let {
    term,
    tracker,
    host,
    rightInset = 0,
    onRerun,
    onAskAi
  }: {
    term: EngineTerminal;
    tracker: BlockTracker;
    /** The element the terminal was opened in. */
    host: HTMLElement;
    /** Space kept free at the top right (the round buttons there), in px. */
    rightInset?: number;
    onRerun: (command: string) => void;
    onAskAi: (block: CommandBlock, output: string) => void;
  } = $props();

  interface Drawn {
    block: CommandBlock;
    top: number;
    height: number;
    /** The block's first row is on screen (else it started above the viewport). */
    headVisible: boolean;
    /** Height of the command rows on screen (the block's header). */
    headHeight: number;
    /** The status chip fits on the first row, right of the command. */
    metaFits: boolean;
    /** The block ends on screen (else it runs on below the viewport). */
    footVisible: boolean;
  }

  let layer: HTMLDivElement;
  let drawn = $state<Drawn[]>([]);
  let hoveredId = $state<number | null>(null);
  let copied = $state<'command' | 'output' | null>(null);
  let geometry = $state({ top: 0, left: 0, width: 0, cell: 0 });
  let frame = 0;

  /** The terminal's drawing surface: xterm's screen, or ghostty-web's canvas. */
  function screen(): HTMLElement | null {
    return host.querySelector<HTMLElement>('.xterm-screen') ?? host.querySelector('canvas');
  }

  function measure(): boolean {
    const el = screen();
    const parent = layer?.offsetParent as HTMLElement | null;
    if (!el || !parent || !term.rows) return false;
    const r = el.getBoundingClientRect();
    const p = parent.getBoundingClientRect();
    geometry = { top: r.top - p.top, left: r.left - p.left, width: r.width, cell: r.height / term.rows };
    return geometry.cell > 0;
  }

  function redraw(): void {
    frame = 0;
    const buf = term.buffer.active;
    if (buf.type === 'alternate' || !measure()) {
      drawn = [];
      return;
    }
    const first = buf.viewportY;
    const last = first + term.rows - 1;
    const next: Drawn[] = [];
    for (const block of tracker.blocks) {
      const range = tracker.range(block);
      if (range.bottom < first || range.top > last) continue;
      const top = Math.max(range.top, first);
      const bottom = Math.min(range.bottom, last);
      const headRows = range.top >= first ? Math.min(range.commandBottom, last) - range.top + 1 : 0;
      // Whole pixels at row boundaries, so lines and bands sit exactly between rows.
      const y = (row: number) => Math.round(geometry.top + (row - first) * geometry.cell);
      next.push({
        block,
        top: y(top),
        height: y(bottom + 1) - y(top),
        headVisible: range.top >= first,
        headHeight: headRows > 0 ? y(range.top + headRows) - y(range.top) : 0,
        metaFits: tracker.headerLength(block) < term.cols - 14,
        footVisible: range.bottom <= last
      });
    }
    drawn = next;
    if (hoveredId != null && !next.some((d) => d.block.id === hoveredId)) hoveredId = null;
  }

  function schedule(): void {
    if (!frame) frame = requestAnimationFrame(redraw);
  }

  // Which block is under the mouse — worked out from the row, since the layer itself
  // lets the pointer through.
  function onPointerMove(event: PointerEvent): void {
    if ((event.target as HTMLElement).closest?.('.block-toolbar')) return;
    if (!geometry.cell) return;
    const y = event.clientY - (layer.offsetParent as HTMLElement).getBoundingClientRect().top - geometry.top;
    const row = Math.floor(y / geometry.cell);
    if (row < 0 || row >= term.rows) {
      hoveredId = null;
      return;
    }
    hoveredId = tracker.at(term.buffer.active.viewportY + row)?.id ?? null;
  }

  function onPointerLeave(): void {
    hoveredId = null;
  }

  function duration(ms: number | undefined): string {
    if (ms === undefined) return '';
    if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
    if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
    if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
    return `${Math.floor(ms / 60_000)} m ${Math.round((ms % 60_000) / 1000)} s`;
  }

  async function copy(kind: 'command' | 'output', text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      copied = kind;
      setTimeout(() => (copied = null), 1200);
    } catch {
      // Clipboard refused (no focus): nothing to show.
    }
    term.focus();
  }

  onMount(() => {
    const wrapper = layer.parentElement!;
    wrapper.addEventListener('pointermove', onPointerMove);
    wrapper.addEventListener('pointerleave', onPointerLeave);
    const subs = [term.onScroll(schedule), term.onWriteParsed(schedule)];
    const stopTracker = tracker.onChange(schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(host);
    schedule();
    return () => {
      wrapper.removeEventListener('pointermove', onPointerMove);
      wrapper.removeEventListener('pointerleave', onPointerLeave);
      for (const s of subs) s.dispose();
      stopTracker();
      resize.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  });

  const toolBtn =
    'grid h-6 w-6 place-items-center rounded-md text-muted transition hover:bg-[var(--surface-inset)] hover:text-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div bind:this={layer} class="blocks-layer pointer-events-none absolute inset-0 z-[5]" aria-hidden={drawn.length === 0}>
  {#each drawn as d (d.block.id)}
    {@const hovered = hoveredId === d.block.id}
    {@const failed = d.block.exitCode !== undefined && d.block.exitCode !== 0}
    {@const ok = d.block.exitCode === 0}
    {@const running = tracker.isRunning(d.block)}
    <!-- The block spans exactly its rows and the terminal's width; its status stripe sits
         in the padding left of the text, so nothing is drawn over a character. -->
    <div
      class="block absolute"
      class:hovered
      class:failed
      class:ok
      class:running={running}
      class:head={d.headVisible}
      style="top: {d.top}px; height: {d.height}px; left: {Math.round(geometry.left)}px; width: {Math.round(geometry.width)}px;"
      data-testid="command-block"
      data-command={d.block.command}
    >
      <span class="block-status" class:cut-top={!d.headVisible} class:cut-bottom={!d.footVisible}></span>
      {#if d.headVisible && d.metaFits && !hovered}
        <span
          class="block-meta"
          style="height: {(d.headHeight || geometry.cell) - 1}px; right: {(d.top < 40 ? rightInset : 0) + 4}px; --spin: {Math.max(6, Math.min(9, Math.floor(geometry.cell * 0.5)))}px;"
        >
          {#if running}
            <span class="meta-spinner"></span>
          {:else if failed}
            <span class="meta-fail">exit {d.block.exitCode}</span>
          {:else if ok}
            <span class="meta-ok">✓</span>
          {/if}
          {#if d.block.durationMs !== undefined}<span>{duration(d.block.durationMs)}</span>{/if}
        </span>
      {/if}
    </div>
    {#if hovered}
      <div
        class="block-toolbar pointer-events-auto absolute flex items-center gap-0.5 rounded-lg border border-default bg-surface-raised p-0.5"
        style="top: {Math.max(Math.round(d.top + (d.headVisible ? geometry.cell / 2 : 0) - 15), 2)}px; right: {(d.top < 40 ? rightInset : 0) + 12}px;"
        role="toolbar"
        aria-label="Command actions"
        data-testid="block-toolbar"
        transition:fly={{ y: -4, duration: 130 }}
      >
        {#if d.block.exitCode !== undefined || d.block.durationMs !== undefined}
          <span class="flex items-center gap-1.5 px-2 font-mono text-[11px] text-muted">
            {#if d.block.exitCode !== undefined}
              <span
                class={failed ? 'text-status-crit' : 'text-status-ok'}
                title={failed ? `Exited with status ${d.block.exitCode}` : 'Succeeded'}
              >
                {failed ? `exit ${d.block.exitCode}` : '✓'}
              </span>
            {/if}
            {#if d.block.durationMs !== undefined}<span>{duration(d.block.durationMs)}</span>{/if}
          </span>
          <span class="mx-0.5 h-4 w-px bg-[var(--border)]"></span>
        {/if}
        <button type="button" class={toolBtn} title="Copy command" aria-label="Copy command" onclick={() => void copy('command', d.block.command)}>
          <Icon name={copied === 'command' ? 'check' : 'copy'} size={13} />
        </button>
        <button
          type="button"
          class={toolBtn}
          title="Copy output"
          aria-label="Copy output"
          onclick={() => void copy('output', tracker.output(d.block))}
        >
          <Icon name={copied === 'output' ? 'check' : 'file'} size={13} />
        </button>
        <button type="button" class={toolBtn} title="Run again" aria-label="Run again" onclick={() => onRerun(d.block.command)}>
          <Icon name="refresh" size={13} />
        </button>
        <span class="mx-0.5 h-4 w-px bg-[var(--border)]"></span>
        <button
          type="button"
          class="{toolBtn} hover:!text-accent"
          title="Ask the AI about this"
          aria-label="Ask the AI about this"
          onclick={() => onAskAi(d.block, tracker.output(d.block))}
        >
          <Icon name="sparkle" size={13} />
        </button>
      </div>
    {/if}
  {/each}
</div>

<style>
  .block {
    --tone: var(--text-faint);
    transition: background-color 120ms ease;
  }
  .block.ok {
    --tone: var(--status-ok);
  }
  .block.failed {
    --tone: var(--status-crit);
  }
  .block.running {
    --tone: var(--accent);
  }
  /* A hairline on the boundary between two commands, across the whole terminal. */
  .block.head::before {
    content: '';
    position: absolute;
    left: -2px;
    right: 0;
    top: 0;
    height: 1px;
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }
  .block.hovered {
    background: color-mix(in srgb, var(--text) 4%, transparent);
  }
  .block.failed.hovered {
    background: color-mix(in srgb, var(--status-crit) 6%, transparent);
  }
  /* The status stripe, in the padding left of the text, a little shorter than the block so
     neighbouring stripes don't run into each other. */
  .block-status {
    position: absolute;
    left: -6px;
    width: 2px;
    top: 3px;
    bottom: 3px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--tone) 55%, transparent);
    transition: background-color 120ms ease;
  }
  .block-status.cut-top {
    top: 0;
  }
  .block-status.cut-bottom {
    bottom: 0;
  }
  .block.hovered .block-status,
  .block.failed .block-status {
    background: var(--tone);
  }
  .block.running .block-status {
    animation: breathe 1.4s ease-in-out infinite;
  }
  /* Below the hairline (1px), centred on the command's row. */
  .block-meta {
    position: absolute;
    top: 1px;
    display: flex;
    align-items: center;
    gap: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    line-height: 1;
    color: var(--text-faint);
  }
  .meta-ok {
    color: var(--status-ok);
  }
  .meta-fail {
    color: var(--status-crit);
  }
  /* Sized from the row height, so it never reaches the hairline on a small font. */
  .meta-spinner {
    box-sizing: border-box;
    width: var(--spin);
    height: var(--spin);
    border-radius: 9999px;
    border: 1.5px solid color-mix(in srgb, var(--accent) 30%, transparent);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  .block-toolbar {
    box-shadow: var(--shadow-soft);
  }
  @keyframes breathe {
    50% {
      opacity: 0.35;
    }
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
