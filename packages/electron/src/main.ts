import { app, BrowserWindow, ipcMain, safeStorage, screen } from 'electron';
import { join } from 'node:path';

import { APP_ORIGIN, registerAppProtocolHandler, registerAppScheme } from './appProtocol.js';
import { installApplicationMenu } from './applicationMenu.js';
import { registerTitleBarIpc, titleBarOptions } from './titleBar.js';
import { closeAi, registerAiIpc } from './ipc/ai.js';
import { registerAutomationsIpc } from './ipc/automations.js';
import { registerConnectionBundlesIpc } from './ipc/connectionBundles.js';
import { registerHostsIpc } from './ipc/hosts.js';
import { registerOnePasswordIpc } from './ipc/onePassword.js';
import { registerGitHubIpc } from './ipc/github.js';
import { registerKeySetupIpc } from './ipc/keysetup.js';
import { registerZshIpc } from './ipc/zsh.js';
import { cleanUpRdpOnQuit, registerRdpIpc } from './ipc/rdp.js';
import { closeEmbeddedRdp, registerRdpEmbeddedIpc } from './ipc/rdpEmbedded.js';
import { registerRemoteDesktopIpc } from './ipc/remoteDesktop.js';
import { closeVnc, registerVncIpc } from './ipc/vnc.js';
import { registerSettingsIpc } from './ipc/settings.js';
import { registerSftpIpc } from './ipc/sftp.js';
import { registerSudoIpc } from './ipc/sudo.js';
import { registerSystemIpc } from './ipc/system.js';
import { registerTerminalIpc } from './ipc/terminal.js';
import { clearUpdateSplash } from './core/updateSplash.js';
import { registerUpdateIpc } from './ipc/update.js';
import { loadAllHosts } from './core/config/hosts.js';
import { setSecretCipher } from './core/config/secretCipher.js';
import { GuiState } from './state/guiState.js';
import { loadWindowState, revealWindow, trackWindowState } from './windowState.js';

/**
 * Remoty Desktop entry point. Ports the startup contract from
 * crates/omnyssh-gui/src/main.rs: a hidden window revealed only once the
 * renderer has actually painted, so launch never flashes a blank/wrong-color
 * frame, with a fallback reveal for a renderer that never loads (the app has
 * no tray icon, so a window nobody can see or reach must not linger).
 */

// Same value as tauri.conf.json's window `backgroundColor` — the dark theme's
// `--bg` token (packages/ui/src/app.css).
const BACKGROUND_COLOR = '#171717';

/** The window's icon. Packaged on Windows and macOS the window takes the icon of its
 *  .exe / .app bundle; this covers Linux, where a window has none of its own, and
 *  `npm run dev:electron`, which runs the plain electron binary and would otherwise
 *  show Electron's default icon. */
function windowIcon(): string | undefined {
  if (process.platform === 'darwin') return undefined;
  return app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(__dirname, '..', '..', '..', 'build', 'icons', '256x256.png');
}

/** How long the hidden window may wait for the page before it is revealed anyway. */
const REVEAL_FALLBACK_MS = 3000;

let mainWindow: BrowserWindow | undefined;
let settingsWindow: BrowserWindow | undefined;
const state = new GuiState(() => mainWindow);

// Must run before `app.whenReady()`.
registerAppScheme();

function createWindow(): BrowserWindow {
  const geometry = loadWindowState(screen.getAllDisplays().map((d) => d.workArea));

  const win = new BrowserWindow({
    title: 'Remoty',
    icon: windowIcon(),
    width: geometry.width,
    height: geometry.height,
    x: geometry.x,
    y: geometry.y,
    minWidth: 880,
    minHeight: 560,
    backgroundColor: BACKGROUND_COLOR,
    show: false,
    ...titleBarOptions(),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });

  trackWindowState(win);

  let revealed = false;
  const reveal = (): void => {
    if (revealed || win.isDestroyed()) return;
    revealed = true;
    revealWindow(win, geometry.maximized);
    win.focus();
  };

  // Reveal once the document (stylesheet included) is up. A later reload
  // must not raise the window over whatever the user is doing.
  win.webContents.once('did-finish-load', reveal);

  // A renderer that never loads must not leave an invisible, unreachable
  // process running — there is no tray icon to recover it from.
  setTimeout(reveal, REVEAL_FALLBACK_MS);

  loadApp(win);

  return win;
}

/** Loads the app into `win`; `query` picks what it shows (`?window=settings`). */
function loadApp(win: BrowserWindow, query = ''): void {
  const base = process.env.REMOTY_DEV_SERVER_URL ?? `${APP_ORIGIN}/`;
  void win.loadURL(query ? new URL(query, base).toString() : base);
}

/**
 * Settings in a window of its own, a child of the main window: it can be moved
 * aside while the main window stays usable, and stays above it. One at a time —
 * asking again brings the open one to the front. Prefs it changes reach the main
 * window through the renderer's shared localStorage (see `stores/crossWindow.ts`).
 */
function openSettingsWindow(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const win = new BrowserWindow({
    title: 'Settings',
    icon: windowIcon(),
    parent,
    width: 960,
    height: 720,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: BACKGROUND_COLOR,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  settingsWindow = win;
  win.on('closed', () => {
    if (settingsWindow === win) settingsWindow = undefined;
  });

  // Centred over the main window rather than wherever the OS puts a new one.
  if (parent) {
    const p = parent.getBounds();
    const [w, h] = win.getSize();
    win.setPosition(Math.round(p.x + (p.width - w) / 2), Math.round(p.y + (p.height - h) / 2));
  }

  let shown = false;
  const show = (): void => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
    win.focus();
  };
  win.webContents.once('did-finish-load', show);
  setTimeout(show, REVEAL_FALLBACK_MS);

  loadApp(win, '?window=settings');
}

app.whenReady().then(async () => {
  // Started by an update: the "Updating…" window the old version left can close now.
  clearUpdateSplash();

  // Backs every stored Host password with OS-level encryption (Windows DPAPI / macOS
  // Keychain / Linux libsecret) instead of hosts.toml's previous plaintext — must run
  // before the `loadAllHosts()` a few lines down, and before any IPC handler that
  // might load/save hosts, so nothing ever reads/writes a password without it.
  setSecretCipher({
    get available() {
      return safeStorage.isEncryptionAvailable();
    },
    encrypt: (plainText) => safeStorage.encryptString(plainText),
    decrypt: (ciphertext) => safeStorage.decryptString(ciphertext)
  });

  // Replaces Electron's default menu, whose Edit roles would otherwise swallow the
  // terminal's Ctrl+C/Z/A before the shell ever sees them.
  installApplicationMenu();

  registerAppProtocolHandler(join(__dirname, '..', '..', 'ui', 'build'));

  registerHostsIpc(ipcMain, state);
  registerSettingsIpc(ipcMain);
  registerSystemIpc(ipcMain);
  registerTitleBarIpc(ipcMain);
  registerTerminalIpc(ipcMain, state);
  registerSftpIpc(ipcMain, state);
  registerSudoIpc(ipcMain, state);
  registerKeySetupIpc(ipcMain, state);
  registerZshIpc(ipcMain, state);
  registerUpdateIpc(ipcMain, state);
  registerAutomationsIpc(ipcMain, state);
  registerRemoteDesktopIpc(ipcMain);
  registerConnectionBundlesIpc(ipcMain, state);
  registerRdpIpc(ipcMain, state);
  registerRdpEmbeddedIpc(ipcMain, state);
  registerVncIpc(ipcMain, state);
  registerOnePasswordIpc(ipcMain);
  registerGitHubIpc(ipcMain);
  registerAiIpc(ipcMain, state);
  ipcMain.handle('open_settings_window', () => {
    openSettingsWindow();
    return null;
  });

  // Pre-load the shared host config so the first `list_hosts` paints
  // immediately, before the renderer's own `reload_hosts` call. A load
  // failure here is non-fatal — the frontend re-attempts and surfaces the error.
  try {
    state.setHosts(await loadAllHosts());
  } catch {
    // Left empty; `reload_hosts` will retry and surface the error.
  }

  mainWindow = createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  state.shutdown();
  closeAi();
  cleanUpRdpOnQuit();
  closeEmbeddedRdp();
  closeVnc();
});
