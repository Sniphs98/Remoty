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
      next.push({
        block,
        top: geometry.top + (top - first) * geometry.cell,
        height: (bottom - top + 1) * geometry.cell,
        headVisible: range.top >= first,
        headHeight: headRows * geometry.cell,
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
    <div
      class="block-card absolute"
      class:hovered
      class:failed
      class:ok
      class:running={d.block.running}
      class:open-top={!d.headVisible}
      class:open-bottom={!d.footVisible}
      style="top: {d.top + (d.headVisible ? 1 : 0)}px; height: {d.height - (d.headVisible ? 1 : 0) - (d.footVisible ? 1 : 0)}px; left: {geometry.left - 14}px; width: {geometry.width + 22}px;"
      data-testid="command-block"
      data-command={d.block.command}
    >
      {#if d.headHeight > 0}
        <div class="block-head" style="height: {d.headHeight + 2}px;"></div>
      {/if}
      <span class="block-status"></span>
      {#if d.headVisible && d.metaFits && !hovered}
        <span class="block-meta" style="height: {geometry.cell}px; right: {(d.top < 40 ? rightInset : 0) + 10}px;" transition:fly={{ x: 4, duration: 120 }}>
          {#if d.block.running}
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
        style="top: {Math.max(d.top + (d.headVisible ? geometry.cell / 2 - 15 : 4), 2)}px; right: {(d.top < 40 ? rightInset : 0) + 16}px;"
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
  /* Each command is a card. Terminal rows sit flush against each other, so the card is
     drawn a pixel inside its rows: neighbouring cards show a hairline gap between them. */
  .block-card {
    --tone: var(--text);
    --edge: color-mix(in srgb, var(--text) 9%, transparent);
    box-sizing: border-box;
    border: 1px solid var(--edge);
    border-radius: 8px;
    background: color-mix(in srgb, var(--text) 2.5%, transparent);
    overflow: hidden;
    transition:
      background-color 140ms ease,
      border-color 140ms ease,
      box-shadow 140ms ease;
  }
  .block-card.open-top {
    border-top-color: transparent;
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }
  .block-card.open-bottom {
    border-bottom-color: transparent;
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }
  .block-card.ok {
    --tone: var(--status-ok);
  }
  .block-card.failed {
    --tone: var(--status-crit);
    --edge: color-mix(in srgb, var(--status-crit) 30%, transparent);
    background: color-mix(in srgb, var(--status-crit) 4%, transparent);
  }
  .block-card.running {
    --tone: var(--accent);
  }
  .block-card.hovered {
    --edge: color-mix(in srgb, var(--text) 22%, transparent);
    background: color-mix(in srgb, var(--text) 5%, transparent);
    box-shadow: var(--shadow-soft);
  }
  .block-card.failed.hovered {
    --edge: color-mix(in srgb, var(--status-crit) 55%, transparent);
    background: color-mix(in srgb, var(--status-crit) 7%, transparent);
  }
  /* The command line gets a slightly stronger band, like a card's title. */
  .block-head {
    position: absolute;
    inset: -1px -1px auto -1px;
    background: color-mix(in srgb, var(--text) 3.5%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--text) 6%, transparent);
  }
  /* The status stripe down the left edge: green, red, or the accent while running. */
  .block-status {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: color-mix(in srgb, var(--tone) 45%, transparent);
  }
  .block-card.hovered .block-status,
  .block-card.failed .block-status {
    background: var(--tone);
  }
  .block-card.running .block-status {
    animation: breathe 1.4s ease-in-out infinite;
  }
  .block-meta {
    position: absolute;
    top: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: var(--text-faint);
  }
  .meta-ok {
    color: var(--status-ok);
  }
  .meta-fail {
    color: var(--status-crit);
  }
  .meta-spinner {
    width: 9px;
    height: 9px;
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
