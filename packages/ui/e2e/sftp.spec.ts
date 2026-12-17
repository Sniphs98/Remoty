import { expect, test, type Page } from '@playwright/test';
import { expectChoice, pick } from './select';

// SFTP dual-pane vertical (tech-gui.md §3.2). e2e runs against the static SPA with the
// Electron preload bridge absent, so we install a `window.remoty` stub at the boundary
// (electron.d.ts). The stub owns an in-memory local + remote filesystem: `list_local_dir`
// returns directly, `sftp_*` commands fire the stamped `sftp-*` events the per-session
// forwarder would emit, and a transfer holds at a progress tick until
// `__completeTransfer()` fires its op-done — so the live progress bar is deterministically
// observable. `__completeTransfer('newest')` finishes the latest one instead, to exercise
// events arriving out of order; every mutating call is logged in `__sftpCalls`. Like the
// real backend, each mutating command's events echo the op id it was sent with.
// observable. Both spawn paths (a card's `files`, and the SFTP spawner via the host
// picker) are load-bearing for the stage.
const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true },
  { name: 'db-1', hostname: 'db-1.example.com', user: 'root', port: 22, tags: [], source: 'manual', hasKey: false }
];

async function boot(
  page: Page,
  opts: { webOneDefaultPath?: string; gpu?: boolean; varFiles?: number; denyWrites?: boolean } = {}
): Promise<void> {
  await page.addInitScript(
    ({ hosts, webOneDefaultPath, gpu, varFiles, denyWrites }) => {
      const win = window as unknown as Record<string, unknown>;
      // These tests read terminal text back from xterm's DOM renderer; with GPU
      // rendering on, it is drawn into a canvas instead.
      localStorage.setItem('remoty-terminal-gpu', String(gpu));
      // These tests read xterm's DOM; Ghostty (the default engine) draws into a canvas.
      localStorage.setItem('remoty-terminal-engine', 'xterm');
      const seededHosts = webOneDefaultPath
        ? hosts.map((h) => (h.name === 'web-1' ? { ...h, defaultPath: webOneDefaultPath } : h))
        : hosts;
      const listeners: Record<string, Array<(payload: unknown) => void>> = {};
      let nextSession = 0;
      let nextTransfer = 0;
      let nextTerminal = 0;
      let terminalWriteBuffer = '';
      const terminalCommands: string[] = [];
      win.__terminalCommands = terminalCommands;
      // Everything typed into the drawer terminal, as sent.
      const terminalWritten = { text: '' };
      win.__terminalWritten = terminalWritten;
      // A pending transfer holds until the test fires its op-done, so the progress bar
      // is observable mid-flight.
      const completions: Array<() => void> = [];

      type Entry = { name: string; path: string; size: number; isDir: boolean };
      const local: Record<string, Entry[]> = {
        '/home/user': [
          { name: 'notes.txt', path: '/home/user/notes.txt', size: 24, isDir: false },
          { name: 'work', path: '/home/user/work', size: 0, isDir: true }
        ],
        '/home/user/work': [{ name: 'plan.md', path: '/home/user/work/plan.md', size: 8, isDir: false }]
      };
      const remote: Record<string, Entry[]> = {
        '/': [
          { name: 'config.yml', path: '/config.yml', size: 64, isDir: false },
          { name: 'var', path: '/var', size: 0, isDir: true },
          { name: 'app.log', path: '/app.log', size: 12, isDir: false },
          { name: 'photo.png', path: '/photo.png', size: 2048, isDir: false }
        ],
        '/var/www': [{ name: 'index.html', path: '/var/www/index.html', size: 10, isDir: false }]
      };
      const remoteContents: Record<string, string> = { '/config.yml': 'key: value\n' };
      // An opt-in huge directory, for the windowed-listing test.
      if (varFiles > 0) {
        remote['/var'] = Array.from({ length: varFiles }, (_, i) => {
          const name = `file-${String(i).padStart(5, '0')}.txt`;
          return { name, path: `/var/${name}`, size: i, isDir: false };
        });
      }

      function parentOf(p: string): string {
        const i = p.lastIndexOf('/');
        return i <= 0 ? '/' : p.slice(0, i);
      }
      function baseName(p: string): string {
        return p.slice(p.lastIndexOf('/') + 1);
      }
      function withParent(path: string, entries: Entry[]): Entry[] {
        if (path === '/') return entries;
        return [{ name: '..', path: parentOf(path), size: 0, isDir: true }, ...entries];
      }
      function addFile(fs: Record<string, Entry[]>, dir: string, name: string): void {
        const list = (fs[dir] ||= []);
        if (!list.some((e) => e.name === name)) {
          list.push({ name, path: dir === '/' ? `/${name}` : `${dir}/${name}`, size: 8, isDir: false });
        }
      }

      function fire(channel: string, payload: unknown): void {
        for (const cb of listeners[channel] ?? []) cb(payload);
      }

      // Fire the oldest (or newest) still-pending transfer's op-done.
      win.__completeTransfer = (which?: 'newest') => (which === 'newest' ? completions.pop() : completions.shift())?.();
      const sftpCalls: string[] = [];
      win.__sftpCalls = sftpCalls;

      win.remoty = {
        invoke: (channel: string, ...args: unknown[]) => {
          switch (channel) {
            case 'list_hosts':
              return Promise.resolve(seededHosts);
            case 'reload_hosts':
              return Promise.resolve(null);
            case 'list_local_dir': {
              const path = args[0] as string;
              return Promise.resolve(withParent(path, local[path] ?? []));
            }
            case 'sftp_open': {
              const sid = ++nextSession;
              const hostName = args[0] as string;
              setTimeout(() => fire('sftp-connected', { sessionId: sid, hostName }), 0);
              return Promise.resolve(sid);
            }
            case 'sftp_list': {
              const [sessionId, path] = args as [number, string];
              setTimeout(
                () => fire('sftp-dir-listed', { sessionId, path, entries: withParent(path, remote[path] ?? []) }),
                0
              );
              return Promise.resolve(null);
            }
            case 'sftp_upload': {
              const [sessionId, src, dest, opId] = args as [number, string, string, number];
              sftpCalls.push(`upload ${src}`);
              const tid = ++nextTransfer;
              setTimeout(() => fire('transfer-progress', { sessionId, transferId: tid, opId, done: 4, total: 8 }), 0);
              completions.push(() => {
                addFile(remote, parentOf(dest), baseName(dest));
                fire('sftp-op-done', { sessionId, opId, ok: true });
              });
              return Promise.resolve(null);
            }
            case 'sftp_download': {
              const [sessionId, dest, src, opId] = args as [number, string, string, number];
              sftpCalls.push(`download ${src}`);
              const tid = ++nextTransfer;
              setTimeout(() => fire('transfer-progress', { sessionId, transferId: tid, opId, done: 2, total: 8 }), 0);
              completions.push(() => {
                addFile(local, parentOf(dest), baseName(dest));
                fire('sftp-op-done', { sessionId, opId, ok: true });
              });
              return Promise.resolve(null);
            }
            case 'sftp_download_dir': {
              const [sessionId, dest, src, opId] = args as [number, string, string, number];
              sftpCalls.push(`download-dir ${src}`);
              const tid = ++nextTransfer;
              setTimeout(() => fire('transfer-progress', { sessionId, transferId: tid, opId, done: 3, total: 18 }), 0);
              completions.push(() => {
                const list = (local[parentOf(dest)] ||= []);
                if (!list.some((e) => e.path === dest)) list.push({ name: baseName(dest), path: dest, size: 0, isDir: true });
                fire('sftp-op-done', { sessionId, opId, ok: true });
              });
              return Promise.resolve(null);
            }
            case 'sftp_delete': {
              const [sessionId, path, opId] = args as [number, string, number];
              sftpCalls.push(`delete ${path}`);
              if (denyWrites) {
                setTimeout(() => fire('sftp-op-done', { sessionId, opId, ok: false, error: 'Permission denied', denied: true }), 0);
                return Promise.resolve(null);
              }
              const dir = parentOf(path);
              remote[dir] = (remote[dir] ?? []).filter((e) => e.path !== path);
              setTimeout(() => fire('sftp-op-done', { sessionId, opId, ok: true }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_rename': {
              const [sessionId, from, to, opId] = args as [number, string, string, number];
              sftpCalls.push(`rename ${from}`);
              // A real rename: the entry leaves its folder and lands in the target's,
              // so a move between two folders lists correctly on both sides.
              const e = (remote[parentOf(from)] ?? []).find((x) => x.path === from);
              if (e) {
                remote[parentOf(from)] = remote[parentOf(from)].filter((x) => x !== e);
                (remote[parentOf(to)] ||= []).push({ ...e, path: to, name: baseName(to) });
              }
              setTimeout(() => fire('sftp-op-done', { sessionId, opId, ok: true }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_copy': {
              const [sessionId, from, to, opId] = args as [number, string, string, number];
              sftpCalls.push(`copy ${from} ${to}`);
              const e = (remote[parentOf(from)] ?? []).find((x) => x.path === from);
              if (e) (remote[parentOf(to)] ||= []).push({ ...e, path: to, name: baseName(to) });
              setTimeout(() => fire('sftp-op-done', { sessionId, opId, ok: true }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_mkdir': {
              const [sessionId, path, opId] = args as [number, string, number];
              sftpCalls.push(`mkdir ${path}`);
              const dir = parentOf(path);
              const list = (remote[dir] ||= []);
              const name = baseName(path);
              if (!list.some((e) => e.name === name)) list.push({ name, path, size: 0, isDir: true });
              setTimeout(() => fire('sftp-op-done', { sessionId, opId, ok: true }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_read_file': {
              const [, path] = args as [number, string];
              return Promise.resolve(remoteContents[path] ?? '');
            }
            case 'sftp_preview': {
              const [sessionId, path] = args as [number, string];
              setTimeout(() => fire('file-preview', { sessionId, path, content: remoteContents[path] ?? '' }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_write_file': {
              const [, path, content] = args as [number, string, string];
              remoteContents[path] = content;
              win.__lastWrittenPath = path;
              win.__lastWrittenContent = content;
              return Promise.resolve(null);
            }
            case 'sftp_close':
              return Promise.resolve(null);
            // The sudo retry: "letmein" is the host's sudo password.
            case 'sudo_info':
              return Promise.resolve({ remembered: false, onePassword: false });
            case 'sftp_sudo': {
              const [, , op, password] = args as [number, string, { kind: string; path: string }, string | null];
              sftpCalls.push(`sudo ${op.kind} ${op.path} ${password ?? '-'}`);
              if (password === null) return Promise.resolve({ ok: false, reason: 'password', message: 'sudo needs a password on this host.' });
              if (password !== 'letmein') return Promise.resolve({ ok: false, reason: 'badPassword', message: 'Wrong sudo password.' });
              const dir = parentOf(op.path);
              remote[dir] = (remote[dir] ?? []).filter((e) => e.path !== op.path);
              return Promise.resolve({ ok: true });
            }
            case 'save_host':
              win.__savedHost = args[0];
              return Promise.resolve(null);
            // A minimal Automation library — just enough for the "Run automation with this file"
            // context menu item (SftpView.svelte) to have something file-eligible (a
            // `'text'` param) to list and prefill. No `run_automation`/`automation-*` stub:
            // the feature under test is the prefill, not a full run.
            case 'list_automations':
              return Promise.resolve([
                { name: 'unzip', params: [{ name: 'archive', kind: 'text' }], nodes: [], edges: [] }
              ]);
            // The Snippet library behind the remote right-click menus. In the "SFTP menu"
            // category: one that wants the clicked path (offered on a file, in its
            // "Archives" submenu), two that don't (offered on empty space, run in the
            // folder being browsed). "uptime" has no category, so it's in no menu.
            case 'list_snippets':
              return Promise.resolve([
                { id: 's1', name: 'extract', command: 'tar -xf {{file}}', timeoutSecs: 300, category: 'SFTP menu', submenu: 'Archives' },
                { id: 's2', name: 'disk free', command: 'df -h', timeoutSecs: 300, category: 'SFTP menu' },
                // Saved from the editor on Windows: `\r\n` line ends.
                { id: 's3', name: 'report', command: 'echo "hello"\r\nfor f in *.log; do\r\n  wc -l "$f"\r\ndone\r\n', timeoutSecs: 300, category: 'SFTP menu' },
                { id: 's4', name: 'uptime', command: 'uptime', timeoutSecs: 300 }
              ]);
            case 'terminal_open': {
              const sid = ++nextTerminal;
              return Promise.resolve(sid);
            }
            case 'terminal_write': {
              const [, data] = args as [number, number[]];
              terminalWritten.text += String.fromCharCode(...data);
              terminalWriteBuffer += String.fromCharCode(...data);
              const lines = terminalWriteBuffer.split('\n');
              terminalWriteBuffer = lines.pop() ?? '';
              terminalCommands.push(...lines);
              return Promise.resolve(null);
            }
            case 'terminal_resize':
            case 'terminal_close':
              return Promise.resolve(null);
            default:
              return Promise.resolve(null);
          }
        },
        on: (channel: string, cb: (payload: unknown) => void) => {
          (listeners[channel] ||= []).push(cb);
          return () => {
            listeners[channel] = (listeners[channel] ?? []).filter((x) => x !== cb);
          };
        },
        settings: { get: () => Promise.resolve(undefined), set: () => Promise.resolve() },
        openExternal: () => Promise.resolve(),
        homeDir: () => Promise.resolve('/home/user'),
        getPathForFile: () => ''
      };
    },
    {
      hosts: HOSTS,
      webOneDefaultPath: opts.webOneDefaultPath,
      gpu: opts.gpu ?? false,
      varFiles: opts.varFiles ?? 0,
      denyWrites: opts.denyWrites ?? false
    }
  );

  await page.goto('/');
  await expect(page.getByText('2 hosts')).toBeVisible();
}

test('host-first: a card’s files opens SFTP and browses both sides', async ({ page }) => {
  await boot(page);

  // Host-first spawn — a Dashboard card's `files`, no picker (tech-gui.md §2, §3.2).
  await page.getByTitle('files on web-1').click();

  await expect(page.getByRole('button', { name: 'web-1 · sftp', exact: true })).toBeVisible();
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });

  // Both panes list their own filesystem, from distinct commands (local direct, remote event).
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();
});

test('round-trip: upload a local file to the remote, then download a remote file', async ({
  page
}) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();

  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  // Upload: mark the local file, click Upload — the live progress bar shows mid-flight.
  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await page.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByLabel('transfer progress')).toBeVisible();

  // Complete it: op-done drains the batch, the remote pane re-lists with the new file.
  await page.evaluate(() => (window as unknown as { __completeTransfer: () => void }).__completeTransfer());
  await expect(remotePane.getByText('notes.txt')).toBeVisible();
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);

  // Download: mark a remote file, click Download, complete — the local pane re-lists it.
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await page.getByRole('button', { name: 'Download' }).click();
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __completeTransfer: () => void }).__completeTransfer());
  await expect(localPane.getByText('config.yml')).toBeVisible();
});

test('a whole folder downloads as one transfer, from the button or the right-click menu', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  const calls = () => page.evaluate(() => (window as unknown as { __sftpCalls: string[] }).__sftpCalls.slice());
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  // Marked folder + file: Download takes both, the folder as one op.
  await remotePane.getByRole('checkbox', { name: 'Mark var' }).click();
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await page.getByRole('button', { name: 'Download' }).click();
  await expect.poll(async () => (await calls()).sort()).toEqual(['download /config.yml', 'download-dir /var']);
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __completeTransfer: () => void };
    w.__completeTransfer();
    w.__completeTransfer();
  });
  await expect(localPane.getByTitle('var', { exact: true })).toBeVisible();

  // The context menu offers it on a folder alone, too.
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await remotePane.getByTitle('var', { exact: true }).click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Download', exact: true }).click();
  await expect.poll(calls).toContain('download-dir /var');
  await expect.poll(async () => (await calls()).filter((c) => c === 'download-dir /var').length).toBe(2);
});

test('an inactive tab’s modal never overlays another entity (§2 exactly-one-active)', async ({
  page
}) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  await expect(page.getByRole('region', { name: 'web-1', exact: true })).toBeVisible();
  // Return to the Dashboard (a session hides it) to open a second SFTP session.
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByTitle('files on db-1').click();
  await expect(page.getByRole('region', { name: 'db-1', exact: true })).toBeVisible();

  // Open db-1's New-folder modal. The modal scrim traps the sidebar, so the ⌘K
  // navigator is the reachable way to switch entity while a modal is open.
  await page.getByRole('button', { name: 'Folder' }).click();
  await expect(page.getByRole('dialog', { name: 'New folder' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('textbox').fill('web-1');
  await page.keyboard.press('Enter');

  // Activating the web-1 session must fully hide db-1's modal — never two at once.
  await expect(page.getByRole('region', { name: 'web-1', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'New folder' })).toHaveCount(0);
});

test('action-first: the SFTP spawner opens the host picker, then a live session', async ({
  page
}) => {
  await boot(page);

  await page.getByRole('button', { name: 'SFTP', exact: true }).click();
  await page.getByRole('dialog').getByText('web-1', { exact: true }).click();

  await expect(page.getByRole('button', { name: 'web-1 · sftp', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'web-1' }).getByText('config.yml')).toBeVisible();
});

test('click selects a single entry; shift-click ranges; ctrl-click toggles within it', async ({
  page
}) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('app.log')).toBeVisible();
  const mark = (name: string) => remotePane.getByRole('checkbox', { name: `Mark ${name}` });

  // A plain click selects just that entry.
  await remotePane.getByTitle('config.yml').click();
  await expect(mark('config.yml')).toHaveAttribute('aria-checked', 'true');
  await expect(mark('var')).toHaveAttribute('aria-checked', 'false');
  await expect(mark('app.log')).toHaveAttribute('aria-checked', 'false');

  // Shift-clicking the last entry selects the whole run in between too, not just the
  // two ends — config.yml, var, app.log are contiguous in the listing.
  await remotePane.getByTitle('app.log').click({ modifiers: ['Shift'] });
  await expect(mark('config.yml')).toHaveAttribute('aria-checked', 'true');
  await expect(mark('var')).toHaveAttribute('aria-checked', 'true');
  await expect(mark('app.log')).toHaveAttribute('aria-checked', 'true');

  // Ctrl-click removes just that one entry from the selection, leaving the rest marked.
  await remotePane.getByTitle('var').click({ modifiers: ['Control'] });
  await expect(mark('config.yml')).toHaveAttribute('aria-checked', 'true');
  await expect(mark('var')).toHaveAttribute('aria-checked', 'false');
  await expect(mark('app.log')).toHaveAttribute('aria-checked', 'true');

  // A later plain click elsewhere replaces the whole selection again. A directory would
  // navigate on a plain click instead (tested separately), so this uses a file.
  await remotePane.getByTitle('config.yml').click();
  await expect(mark('config.yml')).toHaveAttribute('aria-checked', 'true');
  await expect(mark('var')).toHaveAttribute('aria-checked', 'false');
  await expect(mark('app.log')).toHaveAttribute('aria-checked', 'false');
});

test('a single click navigates into a folder; on a file it only selects', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  // A file click selects it — it must not navigate or open anything.
  await remotePane.getByTitle('config.yml').click();
  await expect(remotePane.getByRole('checkbox', { name: 'Mark config.yml' })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await expect(remotePane.getByText('var')).toBeVisible();

  // A folder click navigates straight in — no double-click needed.
  await remotePane.getByTitle('var').click();
  await expect(remotePane.getByText('..')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toHaveCount(0);
});

test('right-click opens a context menu; Delete asks for confirmation, then removes the entry', async ({
  page
}) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('app.log')).toBeVisible();

  await remotePane.getByTitle('app.log').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  // Right-clicking an unselected entry selects just it, so Rename (single-only) is offered.
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeEnabled();

  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Deleting is destructive with no undo, so it's confirmed before anything happens.
  const confirm = page.getByRole('dialog', { name: 'Delete' });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText('“app.log”')).toBeVisible();
  await expect(remotePane.getByText('app.log')).toBeVisible();

  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(remotePane.getByText('app.log')).toHaveCount(0);
  await expect(remotePane.getByText('config.yml')).toBeVisible();
});

test('cancelling the delete confirmation leaves the entry alone', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('app.log')).toBeVisible();

  await remotePane.getByTitle('app.log').click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click();

  const confirm = page.getByRole('dialog', { name: 'Delete' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(remotePane.getByText('app.log')).toBeVisible();
});

test('right-click on empty pane space offers New folder without selecting anything', async ({
  page
}) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  // Right-click the region below the listed rows, not any specific entry. The three
  // short rows don't fill the scrollable pane, so its own bottom edge is always clear.
  const region = page.getByRole('region', { name: 'web-1 file list' });
  const box = await region.boundingBox();
  await region.click({ button: 'right', position: { x: 10, y: (box?.height ?? 200) - 10 } });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'New folder' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);

  await menu.getByRole('menuitem', { name: 'New folder' }).click();
  await expect(page.getByRole('dialog', { name: 'New folder' })).toBeVisible();
});

test('"Run automation with this file" prefills the clicked file\'s path and this host', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('app.log')).toBeVisible();

  await remotePane.getByTitle('app.log').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitem', { name: 'Run automation with this file…' }).click();

  // The searchable picker opens, listing every automation with a `'text'` param to hold
  // the file's path.
  const picker = page.getByRole('dialog', { name: 'Run an automation with app.log' });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'unzip' }).click();

  const runDialog = page.getByRole('dialog', { name: 'Run automation' });
  await expect(runDialog).toBeVisible();
  await expect(runDialog.getByRole('textbox')).toHaveValue('/app.log');

  await runDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('"Run automation with this file" is disabled for a directory', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('var')).toBeVisible();

  await remotePane.getByTitle('var').click({ button: 'right' });
  await expect(page.getByRole('menu').getByRole('menuitem', { name: 'Run automation with this file…' })).toBeDisabled();
});

test("a host's default path opens the remote pane there instead of the server root", async ({
  page
}) => {
  await boot(page, { webOneDefaultPath: '/var/www' });
  await page.getByTitle('files on web-1').click();

  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('index.html')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toHaveCount(0);
});

test('editing a text file opens Monaco, and Save writes the content back', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await remotePane.getByTitle('config.yml').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitem', { name: 'Open' }).click();

  const editorDialog = page.getByRole('dialog', { name: 'Edit /config.yml' });
  await expect(editorDialog).toBeVisible();
  // Monaco is dynamically imported and boots a real worker — give it real time.
  await expect(editorDialog.locator('.monaco-editor')).toBeVisible({ timeout: 15_000 });

  // The language picker starts on the filename's guess and can be switched by hand.
  const languagePicker = editorDialog.getByRole('combobox', { name: 'Language' });
  await expectChoice(languagePicker, 'yaml');
  await pick(languagePicker, 'ini');
  await expectChoice(languagePicker, 'ini');

  // Click the rendered text surface, not Monaco's hidden EditContext input target (it
  // has no visible box of its own) — exactly what a real user clicks, which focuses the
  // input as a side effect.
  await editorDialog.locator('.monaco-editor .view-lines').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('key: changed');

  const saveButton = editorDialog.getByRole('button', { name: 'Save' });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(editorDialog).toHaveCount(0);

  const written = await page.evaluate(
    () => (window as unknown as { __lastWrittenPath?: string; __lastWrittenContent?: string }).__lastWrittenContent
  );
  expect(written).toBe('key: changed');
});

test('hiding local files leaves only the remote pane, and can be undone', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  await expect(page.getByRole('region', { name: 'Local', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Hide local files' }).click();
  await expect(page.getByRole('region', { name: 'Local', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'web-1', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Show local files' }).click();
  await expect(page.getByRole('region', { name: 'Local', exact: true })).toBeVisible();
});

test('the terminal drawer opens cd\'d into the current remote directory, and closes', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await page.getByRole('button', { name: 'Open a terminal here' }).click();
  // xterm is dynamically imported — give it real time to mount.
  await expect(page.locator('.xterm')).toBeVisible({ timeout: 15_000 });

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __terminalCommands: string[] }).__terminalCommands))
    .toEqual(["cd '/'"]);

  await page.getByRole('button', { name: 'Close terminal' }).click();
  await expect(page.locator('.xterm')).toHaveCount(0);
});

test('navigating the remote pane while the terminal is open does not restart the shell', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1' });

  await page.getByRole('button', { name: 'Open a terminal here' }).click();
  await expect(page.locator('.xterm')).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __terminalCommands: string[] }).__terminalCommands))
    .toEqual(["cd '/'"]);

  // Navigate the remote pane to a different directory while the drawer is open.
  await remotePane.getByText('var', { exact: true }).dblclick();
  await expect(remotePane.getByText('..', { exact: true })).toBeVisible();

  // The drawer stayed mounted (one xterm instance, no remount) and never sent a second cd.
  await expect(page.locator('.xterm')).toHaveCount(1);
  const commands = await page.evaluate(() => (window as unknown as { __terminalCommands: string[] }).__terminalCommands);
  expect(commands).toEqual(["cd '/'"]);
});

test('Open falls back to a read-only preview for a binary file the editor refuses', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('photo.png')).toBeVisible();

  await remotePane.getByTitle('photo.png').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Open' })).toBeEnabled();
  await menu.getByRole('menuitem', { name: 'Open' }).click();

  await expect(page.getByRole('dialog', { name: 'File preview' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Edit /photo.png' })).toHaveCount(0);
});

test('a file\'s right-click menu has the SFTP menu snippets that take a file, in their submenu, and runs one with the path', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('app.log')).toBeVisible();

  await remotePane.getByTitle('app.log').click({ button: 'right' });
  const menu = page.getByRole('menu').first();
  // Only the submenu with a {{file}} snippet: "disk free" and "report" don't take one.
  await expect(menu.getByRole('menuitem', { name: 'Snippets' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Archives' }).hover();
  const submenu = page.getByRole('menu', { name: 'Archives' });
  await expect(submenu.getByRole('menuitem')).toHaveText(['extract']);
  await page.screenshot({ path: 'test-results/sftp-snippet-submenu.png' });
  await submenu.getByRole('menuitem', { name: 'extract' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Picking it opens the drawer (one gesture) and runs the command there, after the
  // drawer's own `cd` — with the clicked path shell-quoted in place of {{file}}.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __terminalCommands: string[] }).__terminalCommands))
    .toContain("tar -xf '/app.log'");
});

async function openEmptySpaceMenu(page: Page): Promise<void> {
  await page.getByTitle('files on web-1').click();
  await expect(page.getByRole('region', { name: 'web-1', exact: true }).getByText('config.yml')).toBeVisible();
  const region = page.getByRole('region', { name: 'web-1 file list' });
  const box = await region.boundingBox();
  await region.click({ button: 'right', position: { x: 10, y: (box?.height ?? 200) - 10 } });
}

test('empty space\'s right-click menu has the SFTP menu snippets without placeholders, run in this folder', async ({ page }) => {
  await boot(page);
  await openEmptySpaceMenu(page);

  // "extract" wants {{file}} and "uptime" isn't in the SFTP menu category.
  await expect(page.getByRole('menu').first().getByRole('menuitem', { name: 'Archives' })).toHaveCount(0);
  await page.getByRole('menu').first().getByRole('menuitem', { name: 'Snippets' }).click();
  const submenu = page.getByRole('menu', { name: 'Snippets' });
  await expect(submenu.getByRole('menuitem')).toHaveText(['disk free', 'report']);
  await submenu.getByRole('menuitem', { name: 'disk free' }).click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __terminalCommands: string[] }).__terminalCommands))
    .toContain("cd '/' && df -h");
});

test('a multi-line snippet saved with Windows line ends is typed into the drawer with Linux ones', async ({ page }) => {
  await boot(page);
  await openEmptySpaceMenu(page);
  await page.getByRole('menu').first().getByRole('menuitem', { name: 'Snippets' }).hover();
  await page.getByRole('menu', { name: 'Snippets' }).getByRole('menuitem', { name: 'report' }).click();

  // One line each, as typed — no `\r` (each would be one more Enter), no empty lines.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __terminalCommands: string[] }).__terminalCommands))
    .toEqual(expect.arrayContaining(["cd '/' && echo \"hello\"", 'for f in *.log; do', '  wc -l "$f"', 'done']));
  const written = await page.evaluate(() => (window as unknown as { __terminalWritten: { text: string } }).__terminalWritten.text);
  expect(written).not.toContain('\r');
  expect(written).toContain('echo "hello"\nfor f in *.log; do\n  wc -l "$f"\ndone\n');
  expect(written).not.toContain('done\n\n');
});

test('each entry gets its file-type icon, and an unknown type falls back', async ({ page }) => {
  const failedIconRequests: string[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/file-icons/') && !r.ok()) failedIconRequests.push(`${r.status()} ${r.url()}`);
  });

  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  const iconFor = (name: string) =>
    remotePane.locator('li', { hasText: name }).locator('img[src*="/file-icons/"]').first();

  await expect(iconFor('config.yml')).toHaveAttribute('src', /file_type_(light_)?yaml\.svg$/);
  await expect(iconFor('app.log')).toHaveAttribute('src', /file_type_log\.svg$/);
  await expect(iconFor('photo.png')).toHaveAttribute('src', /file_type_image\.svg$/);
  // A directory never takes a file icon, even when its name looks like one.
  await expect(iconFor('var')).toHaveAttribute('src', /folder/);

  // The icons are real files that actually load — a broken path would still render an
  // <img> with the right src, so assert the responses too.
  expect(failedIconRequests).toEqual([]);
  await expect
    .poll(() =>
      iconFor('config.yml').evaluate((el) => (el as HTMLImageElement).naturalWidth)
    )
    .toBeGreaterThan(0);
});

test('a huge directory renders only the rows in view, and scrolls through all of them', async ({ page }) => {
  await boot(page, { varFiles: 5000 });
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await remotePane.getByTitle('var').click();
  await expect(remotePane.getByText('file-00000.txt')).toBeVisible();

  // Windowed: a screenful plus overscan is mounted, not all 5000 rows.
  const listFiles = page.getByRole('region', { name: 'web-1 file list' });
  expect(await listFiles.locator('li').count()).toBeLessThan(120);

  // The scroll height still spans the whole listing, so the last file is reachable.
  await listFiles.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(remotePane.getByText('file-04999.txt')).toBeVisible();
  await expect(remotePane.getByText('file-00000.txt')).toHaveCount(0);

  // A row far down behaves like any other: clicking selects it.
  await remotePane.getByTitle('file-04999.txt').click();
  await expect(remotePane.getByRole('checkbox', { name: 'Mark file-04999.txt' })).toHaveAttribute('aria-checked', 'true');
});

type SftpTestWindow = { __completeTransfer: (which?: 'newest') => void; __sftpCalls: string[] };
const complete = (page: Page, which?: 'newest') =>
  page.evaluate((w) => (window as unknown as SftpTestWindow).__completeTransfer(w), which);
const sftpCalls = (page: Page) => page.evaluate(() => [...(window as unknown as SftpTestWindow).__sftpCalls]);

test('a batch of downloads runs side by side and settles correctly in any finishing order', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  for (const name of ['config.yml', 'app.log', 'photo.png']) {
    await remotePane.getByRole('checkbox', { name: `Mark ${name}` }).click();
  }
  await page.getByRole('button', { name: 'Download' }).click();

  // All three are sent at once — none waits for another to finish.
  await expect.poll(() => sftpCalls(page)).toEqual(['download /config.yml', 'download /app.log', 'download /photo.png']);
  const progress = page.getByLabel('transfer progress');
  await expect(progress).toContainText('and 2 more');

  // Finish them newest-first: each completion must retire its own file, not the oldest.
  await complete(page, 'newest');
  await expect(progress).toContainText('config.yml');
  await expect(progress).toContainText('and 1 more');
  await complete(page, 'newest');
  await expect(progress).not.toContainText('more');
  await complete(page, 'newest');
  await expect(progress).toHaveCount(0);

  // The batch re-lists the local pane once, with every downloaded file.
  for (const name of ['config.yml', 'app.log', 'photo.png']) await expect(localPane.getByText(name)).toBeVisible();
});

test('a second action waits until the batch before it has finished', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  await expect(remotePane.getByText('app.log')).toBeVisible();

  // Batch 1: a download that holds until completed.
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await page.getByRole('button', { name: 'Download' }).click();
  await expect(page.getByLabel('transfer progress')).toBeVisible();

  // Batch 2: delete another file while batch 1 is still running.
  await remotePane.getByTitle('app.log').click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete' }).getByRole('button', { name: 'Delete', exact: true }).click();

  // Not sent yet: batches never overlap, even when they touch different files.
  expect(await sftpCalls(page)).toEqual(['download /config.yml']);
  await expect(remotePane.getByText('app.log')).toBeVisible();

  await complete(page);
  await expect.poll(() => sftpCalls(page)).toEqual(['download /config.yml', 'delete /app.log']);
  await expect(remotePane.getByText('app.log')).toHaveCount(0);
});

type PathTestWindow = { __savedHost?: { name: string; defaultPath?: string } };

test.describe('favorite folders', () => {
  const localPane = (page: Page) => page.getByRole('region', { name: 'Local', exact: true });
  const remotePane = (page: Page) => page.getByRole('region', { name: 'web-1', exact: true });
  const bar = (page: Page) => page.getByRole('dialog', { name: 'Go to a folder' });

  // Opens ~/work, stars it, and names it "Work" (right-click on it in the path bar → Edit…).
  async function starWork(page: Page, makeDefault = false): Promise<void> {
    await page.getByRole('region', { name: 'Local file list' }).getByRole('button', { name: 'work', exact: true }).click();
    await expect(localPane(page).getByText('plan.md')).toBeVisible();
    await localPane(page).getByRole('button', { name: 'Add to favorites' }).click();
    await expect(localPane(page).getByRole('button', { name: 'Remove from favorites' })).toBeVisible();

    await localPane(page).getByTestId('pane-path').click();
    await bar(page).getByRole('button', { name: 'work', exact: true }).click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Edit…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit favorite' });
    await dialog.getByLabel('Name').fill('Work');
    if (makeDefault) await dialog.getByRole('switch', { name: 'Open SFTP tabs here' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
  }

  test('the star makes a folder a favorite; picking it in the path bar goes there', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(localPane(page).getByText('notes.txt')).toBeVisible();
    await starWork(page);

    await page.getByRole('region', { name: 'Local file list' }).getByRole('button', { name: '..' }).click();
    await expect(localPane(page).getByText('notes.txt')).toBeVisible();
    await expect(localPane(page).getByRole('button', { name: 'Add to favorites' })).toBeVisible();
    await localPane(page).getByTestId('pane-path').click();
    await expect(bar(page).getByText('Favorites')).toBeVisible();
    await bar(page).getByRole('button', { name: 'Work', exact: true }).click();
    await expect(localPane(page).getByText('plan.md')).toBeVisible();
  });

  test('a default favorite is where the next SFTP tab opens its local pane', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(localPane(page).getByText('notes.txt')).toBeVisible();
    await starWork(page, true);

    await page.reload();
    await expect(page.getByText('2 hosts')).toBeVisible();
    await page.getByTitle('files on web-1').click();
    await expect(localPane(page).getByText('plan.md')).toBeVisible();
    await expect(localPane(page).getByText('notes.txt')).toHaveCount(0);
  });

  test('the star again, or Remove on right-click, takes a favorite away', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await starWork(page);

    await localPane(page).getByTestId('pane-path').click();
    await bar(page).getByRole('button', { name: 'Work', exact: true }).click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Remove' }).click();
    await expect(localPane(page).getByRole('button', { name: 'Add to favorites' })).toBeVisible();

    await localPane(page).getByRole('button', { name: 'Add to favorites' }).click();
    await localPane(page).getByRole('button', { name: 'Remove from favorites' }).click();
    await localPane(page).getByTestId('pane-path').click();
    await expect(bar(page).getByText('Favorites')).toHaveCount(0);
  });

  test("a server's folders are starred too, and kept apart from this computer's", async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(remotePane(page).getByText('config.yml')).toBeVisible();

    await remotePane(page).getByTestId('pane-path').click();
    await bar(page).getByRole('textbox', { name: 'Path to go to' }).fill('/var/www');
    await page.keyboard.press('Enter');
    await expect(remotePane(page).getByText('index.html')).toBeVisible();
    await remotePane(page).getByRole('button', { name: 'Add to favorites' }).click();

    await remotePane(page).getByTestId('pane-path').click();
    await bar(page).getByRole('button', { name: '/', exact: true }).first().click();
    await expect(remotePane(page).getByText('config.yml')).toBeVisible();
    await remotePane(page).getByTestId('pane-path').click();
    await page.screenshot({ path: 'test-results/path-bar-favorites.png' });
    await bar(page).getByRole('button', { name: 'www', exact: true }).click();
    await expect(remotePane(page).getByText('index.html')).toBeVisible();

    await localPane(page).getByTestId('pane-path').click();
    await expect(bar(page).getByText('Favorites')).toHaveCount(0);
  });
});

test.describe('the path bar', () => {
  const localPane = (page: Page) => page.getByRole('region', { name: 'Local', exact: true });
  const remotePane = (page: Page) => page.getByRole('region', { name: 'web-1', exact: true });

  test('both panes have headers of the same height', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(remotePane(page).getByText('config.yml')).toBeVisible();
    const left = (await localPane(page).locator('header').boundingBox())!;
    const right = (await remotePane(page).locator('header').boundingBox())!;
    expect(Math.abs(left.height - right.height)).toBeLessThan(1);
  });

  test('a typed path is gone to on Enter; a folder in this one is suggested and picked', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(remotePane(page).getByText('config.yml')).toBeVisible();

    await remotePane(page).getByTestId('pane-path').click();
    const bar = page.getByRole('dialog', { name: 'Go to a folder' });
    await bar.getByRole('textbox', { name: 'Path to go to' }).fill('/var/www');
    await page.keyboard.press('Enter');
    await expect(remotePane(page).getByText('index.html')).toBeVisible();

    // Back up: the folders above are offered, and the folder just left is among the recent ones.
    await remotePane(page).getByTestId('pane-path').click();
    await expect(bar.getByText('Up')).toBeVisible();
    await bar.getByRole('button', { name: '/', exact: true }).first().click();
    await expect(remotePane(page).getByText('config.yml')).toBeVisible();

    await remotePane(page).getByTestId('pane-path').click();
    await bar.getByRole('textbox', { name: 'Path to go to' }).fill('va');
    await expect(bar.getByRole('button', { name: 'var', exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/path-bar.png' });
    await bar.getByRole('button', { name: 'var', exact: true }).click();
    await expect(remotePane(page).getByTestId('pane-path')).toContainText('/var');
  });

  test('the left pane shows this computer or the server, picked in its path bar', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(localPane(page).getByText('notes.txt')).toBeVisible();

    await localPane(page).getByTestId('pane-path').click();
    await page.getByRole('dialog', { name: 'Go to a folder' }).getByRole('button', { name: 'web-1' }).click();
    await expect(page.getByRole('region', { name: 'web-1 · 2 file list' }).getByText('config.yml')).toBeVisible();

    await page.getByRole('region', { name: 'web-1 · 2', exact: true }).getByTestId('pane-path').click();
    await page.getByRole('dialog', { name: 'Go to a folder' }).getByRole('button', { name: 'This computer' }).click();
    await expect(page.getByRole('region', { name: 'Local file list' }).getByText('notes.txt')).toBeVisible();
  });
});

test.describe('two folders on one host', () => {
  const left = (page: Page) => page.getByRole('region', { name: 'web-1 · 2 file list' });
  const right = (page: Page) => page.getByRole('region', { name: 'web-1 file list' });

  async function showSecondFolder(page: Page): Promise<void> {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(right(page).getByText('config.yml')).toBeVisible();
    await page.getByRole('region', { name: 'Local', exact: true }).getByTestId('pane-path').click();
    await page.getByRole('dialog', { name: 'Go to a folder' }).getByRole('button', { name: 'web-1' }).click();
    // It starts where the right pane is.
    await expect(left(page).getByText('config.yml')).toBeVisible();
  }

  test('the left pane can show the host, and switch back to local files', async ({ page }) => {
    await showSecondFolder(page);
    await page.getByRole('region', { name: 'web-1 · 2', exact: true }).getByTestId('pane-path').click();
    await page.getByRole('dialog', { name: 'Go to a folder' }).getByRole('button', { name: 'This computer' }).click();
    await expect(page.getByRole('region', { name: 'Local file list' }).getByText('notes.txt')).toBeVisible();
  });

  test('dragging a file from one folder to the other moves it', async ({ page }) => {
    await showSecondFolder(page);
    await left(page).getByRole('button', { name: 'var', exact: true }).click();
    await right(page).getByRole('button', { name: 'config.yml' }).dragTo(left(page));

    await expect(left(page).getByText('config.yml')).toBeVisible();
    await expect(right(page).getByText('config.yml')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __sftpCalls: string[] }).__sftpCalls)).toContain(
      'rename /config.yml'
    );
  });

  test('Copy leaves the original where it was', async ({ page }) => {
    await showSecondFolder(page);
    await right(page).getByRole('button', { name: 'var', exact: true }).click();
    await left(page).getByRole('checkbox', { name: 'Mark app.log' }).click();
    await page.getByRole('button', { name: 'Copy', exact: true }).first().click();

    await expect(right(page).getByText('app.log')).toBeVisible();
    await expect(left(page).getByText('app.log')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __sftpCalls: string[] }).__sftpCalls)).toContain(
      'copy /app.log /var/app.log'
    );
  });

  test('Ctrl-dragging copies instead of moving', async ({ page }) => {
    await showSecondFolder(page);
    await left(page).getByRole('button', { name: 'var', exact: true }).click();
    await page.keyboard.down('Control');
    await right(page).getByRole('button', { name: 'config.yml' }).dragTo(left(page));
    await page.keyboard.up('Control');

    await expect(left(page).getByText('config.yml')).toBeVisible();
    await expect(right(page).getByText('config.yml')).toBeVisible();
  });

  test('Move sends the marked entries, folders included, into the other folder', async ({ page }) => {
    await showSecondFolder(page);
    await right(page).getByRole('button', { name: 'var', exact: true }).click();
    await left(page).getByRole('checkbox', { name: 'Mark app.log' }).click();
    await left(page).getByRole('checkbox', { name: 'Mark photo.png' }).click();
    await page.getByRole('button', { name: 'Move', exact: true }).first().click();

    await expect(right(page).getByText('app.log')).toBeVisible();
    await expect(right(page).getByText('photo.png')).toBeVisible();
    await expect(left(page).getByText('app.log')).toHaveCount(0);
  });
});

test.describe('the path line', () => {
  // A clipboard of each page's own: the real one is shared by every test running in
  // parallel (and by whoever is using the machine), so tests would read each other's text.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      let text = '';
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (t: string) => void (text = t),
          readText: async () => text
        }
      });
    });
  });

  const pathLine = (page: Page, pane: string) =>
    page.getByRole('region', { name: pane, exact: true }).getByTestId('pane-path');

  test('right-click copies the current path', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(page.getByRole('region', { name: 'web-1', exact: true }).getByText('config.yml')).toBeVisible();

    await pathLine(page, 'web-1').click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Copy path' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('/');
  });

  test('paste path jumps to a path from the clipboard, quotes and all', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    const remote = page.getByRole('region', { name: 'web-1', exact: true });
    await expect(remote.getByText('config.yml')).toBeVisible();

    await page.evaluate(() => navigator.clipboard.writeText('"/var/www"\n'));
    await pathLine(page, 'web-1').click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Paste path' }).click();
    await expect(remote.getByText('index.html')).toBeVisible();
    await expect(pathLine(page, 'web-1')).toHaveText('/var/www');
  });

  test('set as default path saves the host with the current remote path', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    const remote = page.getByRole('region', { name: 'web-1', exact: true });
    await expect(remote.getByText('config.yml')).toBeVisible();
    await page.evaluate(() => navigator.clipboard.writeText('/var/www'));
    await pathLine(page, 'web-1').click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Paste path' }).click();
    await expect(remote.getByText('index.html')).toBeVisible();

    await pathLine(page, 'web-1').click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: 'Set as default path' }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as PathTestWindow).__savedHost))
      .toMatchObject({ name: 'web-1', defaultPath: '/var/www' });
  });

  test('the local side offers copy and paste, but no default path', async ({ page }) => {
    await boot(page);
    await page.getByTitle('files on web-1').click();
    await expect(page.getByRole('region', { name: 'Local', exact: true }).getByText('notes.txt')).toBeVisible();

    await pathLine(page, 'Local').click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Copy path' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Set as default path' })).toHaveCount(0);
  });
});


test('cut, copy and paste from the right-click menu — on the server, and from it to this computer', async ({ page }) => {
  await boot(page);
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1', exact: true });
  const localPane = page.getByRole('region', { name: 'Local' });
  const menu = page.getByRole('menu');
  const calls = () => page.evaluate(() => [...(window as unknown as { __sftpCalls: string[] }).__sftpCalls]);

  // Paste is there from the start, but greyed out until something is cut or copied.
  await remotePane.getByTitle('app.log').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Paste' })).toBeDisabled();

  // Copy app.log, paste it into the folder "var" (right-clicked): a copy on the server.
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await remotePane.getByTitle('var', { exact: true }).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Paste into var' }).click();
  await expect.poll(calls).toContain('copy /app.log /var/app.log');
  await page.screenshot({ path: 'test-results/sftp-paste.png' });

  // Cut config.yml with the keyboard, paste into var: a move (rename) — and the cut is used up.
  await remotePane.getByTitle('config.yml').click();
  await page.keyboard.press('ControlOrMeta+X');
  await remotePane.getByTitle('var', { exact: true }).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Paste into var' }).click();
  await expect.poll(calls).toContain('rename /config.yml');
  await expect(remotePane.getByText('config.yml')).toHaveCount(0);
  await remotePane.getByTitle('photo.png').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Paste' })).toBeDisabled();
  await page.keyboard.press('Escape');

  // From the server to this computer: a copy downloads; a cut can't go there.
  await remotePane.getByTitle('photo.png').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await localPane.getByTitle('notes.txt').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Paste' }).click();
  await expect.poll(calls).toContain('download /photo.png');

  // On this computer there's no Cut (it would have to delete here after an upload).
  await localPane.getByTitle('notes.txt').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Cut' })).toBeDisabled();
});

test('a delete the server refuses for lack of rights offers sudo, and retries with the password', async ({ page }) => {
  await boot(page, { denyWrites: true });
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await remotePane.getByTitle('config.yml').click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete' }).getByRole('button', { name: 'Delete', exact: true }).click();

  // Not a line at the bottom: a dialog in the middle, naming what was refused.
  const dialog = page.getByRole('dialog', { name: 'Permission denied' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Delete “config.yml”')).toBeVisible();

  // A wrong password keeps it open, says so, and empties the field.
  const field = dialog.getByLabel('sudo password for web-1');
  await expect(field).toBeFocused();
  await field.fill('nope');
  await dialog.getByRole('button', { name: 'Run with sudo' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Wrong sudo password.');
  await expect(field).toHaveValue('');

  await field.fill('letmein');
  await dialog.getByRole('button', { name: 'Run with sudo' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(remotePane.getByText('config.yml')).toHaveCount(0);
  const calls = await page.evaluate(() => (window as unknown as { __sftpCalls: string[] }).__sftpCalls);
  expect(calls.filter((c) => c.startsWith('sudo'))).toEqual(['sudo delete /config.yml nope', 'sudo delete /config.yml letmein']);
});

test('canceling the sudo dialog leaves a clear error in the tab', async ({ page }) => {
  await boot(page, { denyWrites: true });
  await page.getByTitle('files on web-1').click();
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await remotePane.getByTitle('config.yml').click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete' }).getByRole('button', { name: 'Delete', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Permission denied' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('Permission denied — 1 action was not done.');
  await expect(remotePane.getByText('config.yml')).toBeVisible();
});
