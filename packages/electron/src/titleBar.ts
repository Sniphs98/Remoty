import { BrowserWindow, Menu, type BrowserWindowConstructorOptions, type IpcMain } from 'electron';

/**
 * The main window draws its own title bar (VS Code style): the OS title bar is hidden
 * and the renderer paints a strip across the top with the search field in the middle
 * (packages/ui/src/lib/components/TitleBar.svelte). The OS keeps its window buttons:
 * the traffic lights on macOS, a native minimise/maximise/close overlay on
 * Windows/Linux, recoloured from the renderer whenever the theme changes.
 *
 * Must match `--appbar-h` in packages/ui/src/app.css (2.25rem).
 */
export const TITLE_BAR_HEIGHT = 36;

/** Dark theme defaults (app.css `--surface` / `--text`); the renderer repaints the
 *  overlay with the live theme as soon as it mounts, before the window is shown. */
const DEFAULT_OVERLAY = { color: '#212121', symbolColor: '#ffffff' };

export function titleBarOptions(platform: NodeJS.Platform = process.platform): BrowserWindowConstructorOptions {
  if (platform === 'darwin') {
    // The traffic lights (14px tall) centred in the strip.
    return { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: (TITLE_BAR_HEIGHT - 14) / 2 } };
  }
  return { titleBarStyle: 'hidden', titleBarOverlay: { ...DEFAULT_OVERLAY, height: TITLE_BAR_HEIGHT } };
}

const HEX = /^#[0-9a-fA-F]{3,8}$/;

export function registerTitleBarIpc(ipcMain: IpcMain): void {
  // Recolour the Windows/Linux window buttons to the renderer's theme.
  ipcMain.handle('window:set-title-bar-colors', (event, colors: { color?: unknown; symbolColor?: unknown }) => {
    if (process.platform === 'darwin') return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const color = typeof colors?.color === 'string' && HEX.test(colors.color) ? colors.color : undefined;
    const symbolColor =
      typeof colors?.symbolColor === 'string' && HEX.test(colors.symbolColor) ? colors.symbolColor : undefined;
    if (!color && !symbolColor) return;
    try {
      win.setTitleBarOverlay({ color, symbolColor, height: TITLE_BAR_HEIGHT });
    } catch {
      // A window without an overlay (the settings window): nothing to recolour.
    }
  });

  // Windows/Linux lose the menu bar with the OS title bar, so the title bar's menu
  // button pops the same application menu up under itself.
  ipcMain.handle('window:popup-menu', (event, at: { x?: unknown; y?: unknown }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const menu = Menu.getApplicationMenu();
    if (!win || !menu) return;
    const x = typeof at?.x === 'number' ? Math.round(at.x) : undefined;
    const y = typeof at?.y === 'number' ? Math.round(at.y) : undefined;
    menu.popup({ window: win, x, y });
  });
}
