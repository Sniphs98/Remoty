<script lang="ts">
  // Command blocks over a terminal tab (terminalBlocks.ts): a hairline between commands,
  // and on hover the block lights up with a small toolbar — copy the command or its
  // output, run it again, ask the AI about it. Drawn as a layer above the terminal's
  // canvas that lets the mouse through (selection, scrolling and mouse reporting stay
  // the terminal's); only the toolbar takes clicks.
  import { onMount } from 'svelte';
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
      next.push({
        block,
        top: geometry.top + (top - first) * geometry.cell,
        height: (bottom - top + 1) * geometry.cell,
        headVisible: range.top >= first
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
    'grid h-6 w-6 place-items-center rounded-full text-muted transition hover:bg-accent hover:text-accent-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div bind:this={layer} class="blocks-layer pointer-events-none absolute inset-0 z-[5]" aria-hidden={drawn.length === 0}>
  {#each drawn as d (d.block.id)}
    {@const hovered = hoveredId === d.block.id}
    {@const failed = d.block.exitCode !== undefined && d.block.exitCode !== 0}
    <div
      class="block-outline absolute"
      class:hovered
      class:failed
      class:running={d.block.running}
      class:head={d.headVisible}
      style="top: {d.top}px; height: {d.height}px; left: {geometry.left - 6}px; width: {geometry.width + 10}px;"
      data-testid="command-block"
      data-command={d.block.command}
    ></div>
    {#if hovered}
      <div
        class="block-toolbar pointer-events-auto absolute flex items-center gap-0.5 rounded-full border border-default bg-surface-raised px-1 py-0.5 shadow-soft"
        style="top: {Math.max(d.top - 13, 2)}px; right: {(d.top < 40 ? rightInset : 0) + 18}px;"
        role="toolbar"
        aria-label="Command actions"
        data-testid="block-toolbar"
      >
        {#if d.block.exitCode !== undefined}
          <span
            class="px-1.5 font-mono text-[11px] {failed ? 'text-status-crit' : 'text-status-ok'}"
            title={failed ? `Exited with status ${d.block.exitCode}` : 'Succeeded'}
          >
            {failed ? `exit ${d.block.exitCode}` : '✓'}
          </span>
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
        <button
          type="button"
          class={toolBtn}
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
  .block-outline {
    border-radius: 6px;
    transition: background-color 120ms ease, box-shadow 120ms ease;
  }
  /* A hairline above each command, where the previous one ended. */
  .block-outline.head::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: -1px;
    height: 1px;
    background: var(--border);
  }
  .block-outline.hovered {
    background: color-mix(in srgb, var(--accent) 9%, transparent);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .block-outline.failed {
    box-shadow: inset 2px 0 0 color-mix(in srgb, var(--status-crit) 55%, transparent);
  }
  .block-outline.failed.hovered {
    background: color-mix(in srgb, var(--status-crit) 9%, transparent);
    box-shadow: inset 2px 0 0 var(--status-crit);
  }
  .block-outline.running.hovered {
    animation: pulse 1.6s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      box-shadow: inset 2px 0 0 transparent;
    }
  }
</style>
