// Auto-scroll for native HTML5 drag & drop: while something is dragged, holding the
// pointer near the top or bottom edge of its scroll container scrolls it, so a card can
// reach a section that is currently off-screen. The mouse wheel is forwarded too, for
// platforms where the browser still delivers wheel events during a drag.

/** Distance from an edge (px) at which auto-scroll kicks in. */
export const EDGE_PX = 80;
/** Fastest scroll step (px per animation frame), reached right at the edge. */
export const MAX_STEP_PX = 22;

/**
 * Scroll step for a pointer at `y` inside a container spanning `top`..`bottom`
 * (viewport coordinates): negative scrolls up, positive down, 0 outside the edge zones.
 * Speed grows the closer the pointer is to the edge (or beyond it).
 */
export function autoScrollStep(y: number, top: number, bottom: number, edge = EDGE_PX, max = MAX_STEP_PX): number {
  const zone = Math.min(edge, (bottom - top) / 3);
  if (zone <= 0) return 0;
  if (y < top + zone) return -Math.ceil(max * Math.min(1, (top + zone - y) / zone));
  if (y > bottom - zone) return Math.ceil(max * Math.min(1, (y - (bottom - zone)) / zone));
  return 0;
}

/** The nearest ancestor that scrolls vertically, or the document's scrolling element. */
export function scrollParent(el: Element | null): Element {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * Start auto-scrolling `from`'s scroll container for the duration of a drag.
 * Returns a stop function; it also stops on its own at `dragend`/`drop`.
 */
export function startDragAutoScroll(from: Element): () => void {
  const container = scrollParent(from);
  const isRoot = container === document.scrollingElement || container === document.documentElement;
  let pointerY: number | null = null;
  let frame = 0;
  let stopped = false;

  const bounds = (): { top: number; bottom: number } => {
    if (isRoot) return { top: 0, bottom: window.innerHeight };
    const r = container.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  };

  const tick = (): void => {
    if (stopped) return;
    if (pointerY !== null) {
      const { top, bottom } = bounds();
      const step = autoScrollStep(pointerY, top, bottom);
      if (step) container.scrollTop += step;
    }
    frame = requestAnimationFrame(tick);
  };

  const onDragOver = (e: DragEvent): void => {
    // Some platforms report 0/0 on the last dragover; ignore it so the view doesn't jump.
    if (e.clientX === 0 && e.clientY === 0) return;
    pointerY = e.clientY;
  };
  const onWheel = (e: WheelEvent): void => {
    container.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    document.removeEventListener('dragover', onDragOver, true);
    document.removeEventListener('wheel', onWheel, true);
    document.removeEventListener('dragend', stop, true);
    document.removeEventListener('drop', stop, true);
  };

  document.addEventListener('dragover', onDragOver, true);
  document.addEventListener('wheel', onWheel, { capture: true, passive: true });
  document.addEventListener('dragend', stop, true);
  document.addEventListener('drop', stop, true);
  frame = requestAnimationFrame(tick);
  return stop;
}
