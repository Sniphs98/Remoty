import { expect, test, type Page } from '@playwright/test';
import { pick } from './select';

// Host management CRUD (tech-gui.md §4.1). e2e runs against the static SPA; the
// Electron preload bridge is absent, so we install a `window.remoty` stub matching
// the `RemotyBridge` shape (electron.d.ts) at the boundary. The stub is stateful:
// save/delete mutate an in-memory list, and `reload_hosts` replays it as a
// `hosts-loaded` event through the same listener the app registers — so a save/delete
// round-trips into the dashboard grid exactly as the real backend would drive it.
const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true },
  { name: 'imported', hostname: 'imported.example.com', user: 'root', port: 22, tags: [], source: 'sshConfig', hasKey: false }
];

async function boot(page: Page, hosts: Array<Record<string, unknown>> = HOSTS): Promise<void> {
  await page.addInitScript(
    ({ hosts }) => {
      const listeners: Record<string, Array<(payload: unknown) => void>> = {};
      const state: { hosts: Array<Record<string, unknown>> } = { hosts: hosts.map((h) => ({ ...h })) };
      // What the import/export channels were called with.
      const bundleCalls: unknown[][] = [];
      (window as unknown as { __bundleCalls: unknown[][] }).__bundleCalls = bundleCalls;

      (window as unknown as { __fire: unknown }).__fire = (channel: string, payload: unknown) => fire(channel, payload);
      function fire(channel: string, payload: unknown): void {
        for (const cb of listeners[channel] ?? []) cb(payload);
      }

      (window as unknown as { remoty: unknown }).remoty = {
        invoke: (channel: string, ...args: unknown[]) => {
          switch (channel) {
            case 'list_hosts':
              return Promise.resolve([...state.hosts]);
            case 'reload_hosts':
              // The real command reloads + restarts pollers, then broadcasts the list.
              setTimeout(() => fire('hosts-loaded', [...state.hosts]), 0);
              return Promise.resolve(null);
            case 'save_host': {
              // Upsert by name as a manual host; the outbound view (HostDto) omits the
              // secret fields the input carried, mirroring the backend map (§3.4).
              const h = args[0] as Record<string, unknown> & { name: string; identityFile?: string };
              const view = {
                name: h.name,
                hostname: h.hostname,
                user: h.user,
                port: h.port,
                tags: (h.tags as string[]) ?? [],
                notes: h.notes,
                source: 'manual',
                hasKey: !!h.identityFile,
                defaultPath: h.defaultPath,
                folder: h.folder
              };
              const i = state.hosts.findIndex((x) => (x as { name: string }).name === view.name);
              if (i >= 0) state.hosts[i] = { ...state.hosts[i], ...view };
              else state.hosts.push(view);
              return Promise.resolve(null);
            }
            // The shells for the dashboard's "This computer" section.
            case 'terminal_profiles':
              return Promise.resolve([{ id: 'pwsh', label: 'PowerShell', kind: 'powershell' }]);
            case 'terminal_open_local':
              return Promise.resolve(99);
            case 'export_ssh_hosts':
              bundleCalls.push([channel, ...args]);
              return Promise.resolve('/home/user/hosts.remoty-ssh-hosts.json');
            case 'preview_ssh_hosts_import':
              // web-1 is taken here (same machine, so overwrite is preselected); db is new
              // and goes through web-1.
              return Promise.resolve({
                token: 't1',
                fileName: 'team.remoty-ssh-hosts.json',
                hosts: [
                  { key: 'db', name: 'db', detail: 'postgres@db.internal:22', conflict: false, suggestedName: 'db', defaultAction: 'rename', onePassword: true, references: ['op://IT/x/password'], passwordOmitted: false, keyOmitted: false, usedBy: [] },
                  { key: 'web-1', name: 'web-1', detail: 'deploy@web-1.example.com:22', conflict: true, suggestedName: 'web-1 (2)', defaultAction: 'overwrite', onePassword: false, references: [], passwordOmitted: false, keyOmitted: true, usedBy: ['db'] }
                ],
                profiles: [],
                missingTunnelHosts: []
              });
            case 'apply_connection_import':
              bundleCalls.push([channel, ...args]);
              // The real command saves and reloads the hosts, which broadcasts them.
              state.hosts.push({ name: 'db', hostname: 'db.internal', user: 'postgres', port: 22, tags: [], source: 'manual', hasKey: false, passwordRef: 'op://IT/db/password' });
              setTimeout(() => fire('hosts-loaded', [...state.hosts]), 0);
              return Promise.resolve({ hosts: 2, profiles: 0 });
            case 'delete_host':
              state.hosts = state.hosts.filter((x) => (x as { name: string }).name !== args[0]);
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
    { hosts }
  );
  await page.goto('/');
  // The dashboard is the default screen; the seeded cards confirm the app booted.
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
}

test('adds a host and it appears as a card', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'Add host' }).click();
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await expect(editor).toBeVisible();
  // Session & dashboard sits next to the connection fields.
  const session = editor.getByRole('region', { name: 'Session & dashboard' });
  const nameField = editor.getByLabel('Name', { exact: true });
  expect((await session.boundingBox())!.x).toBeGreaterThan((await nameField.boundingBox())!.x + 200);
  await editor.screenshot({ path: 'test-results/host-editor.png' });

  await editor.getByLabel('Name', { exact: true }).fill('db-1');
  await editor.getByLabel('Hostname / IP').fill('db-1.example.com');
  await editor.getByLabel('User', { exact: true }).fill('postgres');
  await editor.getByRole('button', { name: 'Add host' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('db-1', { exact: true })).toBeVisible();
  await expect(page.getByText('postgres@db-1.example.com:22')).toBeVisible();
});

test('a default path set on add is there again when the host is reopened for edit', async ({
  page
}) => {
  await boot(page);

  await page.getByRole('button', { name: 'Add host' }).click();
  let editor = page.getByRole('dialog', { name: 'Add host' });
  await editor.getByLabel('Name', { exact: true }).fill('db-1');
  await editor.getByLabel('Hostname / IP').fill('db-1.example.com');
  await editor.getByLabel('Default path', { exact: true }).fill('/var/lib/postgresql');
  await editor.getByRole('button', { name: 'Add host' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit db-1' }).click();
  editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor.getByLabel('Default path', { exact: true })).toHaveValue('/var/lib/postgresql');
});

test('edits a manual host in place', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'Edit web-1' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor).toBeVisible();

  // The name is the on-disk key: fixed on edit.
  await expect(editor.getByLabel(/^Name/)).toHaveAttribute('readonly', '');

  const hostname = editor.getByLabel('Hostname / IP');
  await hostname.fill('web-1b.example.com');
  await editor.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('deploy@web-1b.example.com:22')).toBeVisible();
});

test('deletes a manual host after confirmation', async ({ page }) => {
  await boot(page);
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();

  // Delete is in the host's editor, not on its card.
  await expect(page.getByRole('button', { name: 'Delete web-1' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit web-1' }).click();
  await page.getByRole('dialog', { name: 'Edit host' }).getByRole('button', { name: 'Delete web-1' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete host' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(page.getByText('web-1', { exact: true })).toHaveCount(0);
});

test('an SSH-config host is adopted by editing it', async ({ page }) => {
  await boot(page);

  // The import is marked, and there is nothing here to delete: it lives in
  // ~/.ssh/config, which this app never writes.
  await expect(page.getByText('ssh config')).toBeVisible();

  await page.getByRole('button', { name: 'Edit imported' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Delete imported' })).toHaveCount(0);
  // The form states what saving does, since the SSH config file itself does not change.
  await expect(editor.getByText(/never written/)).toBeVisible();

  await editor.getByLabel('Hostname / IP').fill('adopted.example.com');
  await editor.getByRole('button', { name: 'Save' }).click();

  // Saved as a manual copy: the import badge is gone and delete is now offered.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('root@adopted.example.com:22')).toBeVisible();
  await expect(page.getByText('ssh config')).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit imported' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit host' }).getByRole('button', { name: 'Delete imported' })).toHaveCount(1);
});

test('rejects a new host whose name already exists', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'Add host' }).click();
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await editor.getByLabel('Name', { exact: true }).fill('web-1');
  await editor.getByLabel('Hostname / IP').fill('dupe.example.com');
  await editor.getByRole('button', { name: 'Add host' }).click();

  // The editor stays open with an inline error rather than clobbering the existing host.
  await expect(editor).toBeVisible();
  await expect(editor.getByText('A host named "web-1" already exists')).toBeVisible();
});

test('folders group the cards into sections under "This computer"; dragging a card moves it', async ({ page }) => {
  await boot(page);
  const section = (title: string) => page.getByRole('button', { name: new RegExp(`^${title} \\d+$`) });

  // The local shells come first, then — with no folders yet — every host under "Hosts".
  await expect(section('This computer')).toBeVisible();
  await expect(page.getByTitle('Open PowerShell in a tab')).toBeVisible();
  await expect(section('Hosts')).toBeVisible();

  // A folder, from the editor.
  await page.getByRole('button', { name: 'Edit web-1' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await editor.getByLabel('Folder').fill('Homelab');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(section('Homelab')).toBeVisible();
  await expect(section('Other hosts')).toBeVisible();

  // Collapsing a section hides its cards, and is remembered for next time.
  await section('Homelab').click();
  await expect(section('Homelab')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('web-1', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('remoty-dashboard-collapsed'))).toBe('["folder:Homelab"]');
  await section('Homelab').click();
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();

  // Dragging the imported host's card onto Homelab moves it there.
  const importedCard = page.locator('[draggable="true"]', { hasText: 'imported' });
  await importedCard.dragTo(section('Homelab'));
  await expect(section('Homelab')).toContainText('2');
  await expect(section('Other hosts')).toHaveCount(0);
});

test('"New folder" makes an empty section to drag cards into; an empty folder can be removed', async ({ page }) => {
  await boot(page);
  const section = (title: string) => page.getByRole('button', { name: new RegExp(`^${title} \\d+$`) });

  await page.getByRole('button', { name: 'New folder' }).click();
  const dialog = page.getByRole('dialog', { name: 'New folder' });
  await dialog.getByRole('button', { name: 'Create folder' }).click();
  await expect(dialog.getByText('Give the folder a name')).toBeVisible();
  await dialog.getByLabel('Name').fill('Homelab');
  await dialog.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // An empty section, ready for cards; the rest are "Other hosts" now.
  await expect(section('Homelab')).toContainText('0');
  await expect(page.getByText('Drag host cards here to put them in Homelab.')).toBeVisible();
  await expect(section('Other hosts')).toBeVisible();

  // A name that exists is refused.
  await page.getByRole('button', { name: 'New folder' }).click();
  await dialog.getByLabel('Name').fill('homelab');
  await dialog.getByRole('button', { name: 'Create folder' }).click();
  await expect(dialog.getByText('There is a folder called "homelab" already')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Drag a card in, and out again: the folder stays, empty, until removed.
  await page.locator('[draggable="true"]', { hasText: 'web-1' }).dragTo(section('Homelab'));
  await expect(section('Homelab')).toContainText('1');
  await expect(page.getByRole('button', { name: 'Remove folder Homelab' })).toHaveCount(0);
  await page.locator('[draggable="true"]', { hasText: 'web-1' }).dragTo(section('Other hosts'));
  await expect(section('Homelab')).toContainText('0');
  await page.getByRole('button', { name: 'Remove folder Homelab' }).click();
  await expect(section('Homelab')).toHaveCount(0);
  await expect(section('Hosts')).toBeVisible();
});

test("a folder's actions show on hover; its + adds a host straight into the folder", async ({ page }) => {
  await boot(page, [{ ...HOSTS[0], folder: 'Homelab' }, HOSTS[1]]);
  const section = (title: string) => page.getByRole('button', { name: new RegExp(`^${title} \\d+$`) });
  const actions = page.getByRole('button', { name: 'New host in folder Homelab' }).locator('..');

  // Hidden until the pointer is over the folder's section.
  await expect(section('Homelab')).toBeVisible();
  await expect(actions).toHaveCSS('opacity', '0');
  await page.locator('[draggable="true"]', { hasText: 'web-1' }).hover();
  await expect(actions).toHaveCSS('opacity', '1');

  await page.getByRole('button', { name: 'New host in folder Homelab' }).click();
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await expect(editor.getByLabel('Folder')).toHaveValue('Homelab');
  await editor.getByLabel('Name', { exact: true }).fill('db-1');
  await editor.getByLabel('Hostname / IP').fill('db-1.example.com');
  await editor.getByRole('button', { name: 'Add host' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(section('Homelab')).toContainText('2');
});

test("a folder's gear renames it, moves it among the folders, and sorts its hosts", async ({ page }) => {
  await boot(page, [
    { ...HOSTS[0], folder: 'Homelab' },
    { ...HOSTS[0], name: 'app', folder: 'Homelab' },
    { ...HOSTS[1], folder: 'Kunden' }
  ]);
  const titles = () => page.getByRole('button', { name: /^\S+ \d+$/ }).allInnerTexts();
  const section = (title: string) => page.getByRole('button', { name: new RegExp(`^${title} \\d+$`) });
  await expect(section('Kunden')).toBeVisible();

  await page.getByRole('button', { name: 'Settings for folder Homelab' }).click();
  const dialog = page.getByRole('dialog', { name: 'Folder settings' });
  // A name another folder has is refused.
  await dialog.getByLabel('Name', { exact: true }).fill('kunden');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('There is a folder called "kunden" already')).toBeVisible();

  await dialog.getByLabel('Name', { exact: true }).fill('Lab');
  await pick(dialog.getByLabel('Position'), { label: 'After Kunden' });
  await pick(dialog.getByLabel('Sort hosts'), { label: 'By name (A–Z)' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Renamed with both hosts in it, below Kunden, and listed A–Z.
  await expect(section('Lab')).toContainText('2');
  await expect(section('Homelab')).toHaveCount(0);
  expect((await titles()).map((t) => t.split('\n')[0])).toEqual(['Kunden', 'Lab']);
  const lab = page.locator('div.group\\/section', { has: section('Lab') });
  await expect(lab.locator('[draggable="true"]')).toHaveText([/app/, /web-1/]);
});

test('hosts export to a file — one, a folder, or all — and an import asks about taken names', async ({ page }) => {
  await boot(page);
  const calls = () => page.evaluate(() => (window as unknown as { __bundleCalls: unknown[][] }).__bundleCalls);

  // One host from its editor, then every host from the toolbar.
  await page.getByRole('button', { name: 'Edit web-1' }).click();
  const exportFrom = page.getByRole('dialog', { name: 'Edit host' });
  await exportFrom.getByRole('button', { name: 'Export web-1' }).click();
  await exportFrom.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Export all' }).click();
  await expect.poll(calls).toEqual([
    ['export_ssh_hosts', ['web-1']],
    ['export_ssh_hosts', ['web-1', 'imported'], 'ssh-hosts']
  ]);

  // A folder's header exports the hosts in it.
  await page.getByRole('button', { name: 'Edit web-1' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await editor.getByLabel('Folder').fill('Homelab');
  await editor.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Export folder Homelab' }).click();
  await expect.poll(async () => (await calls()).at(-1)).toEqual(['export_ssh_hosts', ['web-1'], 'Homelab']);

  await page.getByRole('button', { name: 'Import…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import SSH hosts' });
  await expect(dialog.getByText('used by db')).toBeVisible();
  await expect(dialog.getByText('signs in with your SSH agent or ~/.ssh key')).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'Overwrite' })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Imported 2 SSH hosts.')).toBeVisible();
  await expect(page.getByText('db', { exact: true })).toBeVisible();
  expect((await calls()).at(-1)).toEqual(['apply_connection_import', 't1', { hosts: { 'web-1': { action: 'overwrite' } }, profiles: {} }]);
});

test('an offline card shows its panel under the bars, with what the host last reported', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('remoty-host-cache', JSON.stringify({ 'web-1': { lastSeen: Date.now() - 3 * 3_600_000, osInfo: 'Ubuntu 24.04' } }))
  );
  await boot(page, [{ ...HOSTS[0], monitoring: 'ssh' }]);
  const panel = page.getByTestId('offline-panel').first();
  await expect(panel).toContainText('offline');
  await expect(panel).toContainText('last seen 3h ago');
  await expect(panel).toContainText('Ubuntu 24.04');
  // Under the Disk bar, not in place of the bars.
  const disk = page.getByText('Disk', { exact: true }).first();
  expect((await panel.boundingBox())!.y).toBeGreaterThan((await disk.boundingBox())!.y);
});

test('closing a dialog with unsaved changes asks first: keep editing, discard or save', async ({ page }) => {
  await boot(page);
  const editor = page.getByRole('dialog', { name: 'Add host' });
  const prompt = page.getByRole('alertdialog', { name: 'Unsaved changes' });
  const clickBeside = () => page.mouse.click(8, 300);

  // Nothing typed yet: a click beside it just closes it.
  await page.getByRole('button', { name: 'Add host' }).click();
  await clickBeside();
  await expect(editor).toHaveCount(0);

  // With changes, the click beside it asks; "Keep editing" keeps them.
  await page.getByRole('button', { name: 'Add host' }).click();
  await editor.getByLabel('Name', { exact: true }).fill('db-2');
  await clickBeside();
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('db-2');
  await editor.screenshot({ path: 'test-results/unsaved-before.png' });

  // Esc asks too; "Discard" closes without saving.
  await page.keyboard.press('Escape');
  await expect(prompt).toBeVisible();
  await page.screenshot({ path: 'test-results/unsaved-prompt.png', animations: 'disabled' });
  await prompt.getByRole('button', { name: 'Discard' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('db-2', { exact: true })).toHaveCount(0);

  // The × asks as well, and "Save" saves.
  await page.getByRole('button', { name: 'Add host' }).click();
  await editor.getByLabel('Name', { exact: true }).fill('db-2');
  await editor.getByLabel('Hostname / IP').fill('db-2.example.com');
  await editor.getByRole('button', { name: 'Close' }).click();
  await prompt.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('db-2', { exact: true })).toBeVisible();
});

test('a save that fails from the question keeps the dialog open with the reason', async ({ page }) => {
  await boot(page);
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await page.getByRole('button', { name: 'Add host' }).click();
  await editor.getByLabel('Name', { exact: true }).fill('no-hostname');
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
  await expect(editor).toBeVisible();
  await expect(editor.getByText('Hostname / IP cannot be empty')).toBeVisible();
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('no-hostname');
});

test('"Online only" shows just the hosts that are up, and is remembered', async ({ page }) => {
  await boot(page);
  const fire = (hostName: string, kind: string) =>
    page.evaluate(
      ([h, k]) => (window as unknown as { __fire: (c: string, p: unknown) => void }).__fire('host-status-changed', { hostName: h, status: { kind: k } }),
      [hostName, kind]
    );
  await fire('web-1', 'connected');
  await fire('imported', 'failed');

  const toggle = page.getByRole('button', { name: 'All hosts' });
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Online only' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
  await expect(page.getByText('imported', { exact: true })).toHaveCount(0);

  // Still on after a restart of the app.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Online only' })).toBeVisible();
  // Nothing has reported in yet after the reload: nothing is online.
  await expect(page.getByText('No host is online right now.')).toBeVisible();
  await page.getByRole('button', { name: 'Show all hosts' }).click();
  await expect(page.getByText('imported', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'All hosts' })).toHaveAttribute('aria-pressed', 'false');
});

test('holding a dragged card near the bottom edge scrolls the dashboard to off-screen sections', async ({ page }) => {
  // Enough hosts in two folders that the second one starts below the fold.
  const many = Array.from({ length: 16 }, (_, i) => ({
    name: `node-${i}`,
    hostname: `node-${i}.example.com`,
    user: 'root',
    port: 22,
    tags: [],
    source: 'manual',
    hasKey: true,
    folder: i < 15 ? 'Alpha' : 'Zulu'
  }));
  await page.setViewportSize({ width: 1000, height: 600 });
  await boot(page, [...HOSTS, ...many]);
  const section = (title: string) => page.getByRole('button', { name: new RegExp(`^${title} \\d+$`) });
  await expect(section('Zulu')).not.toBeInViewport();

  const scroller = page.locator('.overflow-auto.overscroll-contain');
  const before = await scroller.evaluate((el) => el.scrollTop);

  const card = page.locator('[draggable="true"]', { hasText: 'node-0' });
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 40, { steps: 3 });
  // Hold near the bottom edge; keep nudging so the browser keeps firing dragover.
  for (let i = 0; i < 40 && !(await section('Zulu').isVisible() && (await section('Zulu').boundingBox())!.y < 500); i++) {
    await page.mouse.move(box.x + box.width / 2, 590 - (i % 2), { steps: 1 });
    await page.waitForTimeout(50);
  }
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  await expect(section('Zulu')).toBeInViewport();

  // Dropping onto the section that was off-screen moves the host there.
  const zulu = (await section('Zulu').boundingBox())!;
  await page.mouse.move(zulu.x + 40, zulu.y + zulu.height / 2, { steps: 3 });
  await page.mouse.up();
  await expect(section('Zulu')).toContainText('2');
});
