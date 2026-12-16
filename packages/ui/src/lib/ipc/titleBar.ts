// The custom title bar's two calls into the main process (packages/electron/src/
// titleBar.ts). Both are best-effort no-ops outside Electron (tests, vite preview).

/** Repaint the Windows/Linux window-button overlay in the current theme's colours,
 *  read from the live CSS tokens so the strip and the buttons always agree. */
export function syncTitleBarColors(): void {
  const bridge = typeof window === 'undefined' ? undefined : window.remoty;
  if (!bridge) return;
  const css = getComputedStyle(document.documentElement);
  const color = css.getPropertyValue('--surface').trim();
  const symbolColor = css.getPropertyValue('--text').trim();
  void bridge.invoke('window:set-title-bar-colors', { color, symbolColor }).catch(() => {});
}

/** Pop the application menu up at a point in window coordinates (Windows/Linux,
 *  where hiding the OS title bar also hides the menu bar). */
export function popupAppMenu(x: number, y: number): void {
  const bridge = typeof window === 'undefined' ? undefined : window.remoty;
  if (!bridge) return;
  void bridge.invoke('window:popup-menu', { x, y }).catch(() => {});
}
