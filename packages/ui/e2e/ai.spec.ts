import { expect, test, type Page } from '@playwright/test';
import { openSettings } from './settingsWindow';
import { pick } from './select';

// The AI helper beside a terminal (docs/concepts/ai-integration.md). The Electron bridge
// is stubbed: `ai_*` commands answer like the main process would, with `ai-event`s for
// the streamed answer, and the "remote shell" answers a command with output followed by
// its prompt — so the capture has something real to find the end of.
const HOSTS = [{ name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: [], source: 'manual', hasKey: true }];

// Dictation: Chromium's fake microphone (a beep, see playwright.config.ts) stands in for
// a real one.
test.use({ permissions: ['microphone'] });

type Win = Window & { __aiReports: unknown[]; __aiSends: unknown[]; __aiModes: unknown[] };

async function boot(page: Page, opts: { risk?: string; answer?: string; approval?: string; autoApprove?: string; dictationEngine?: string; dictationModel?: string; polish?: boolean } = {}): Promise<void> {
  await page.context().addInitScript(
    ({ hosts, risk, answer, approval, autoApprove, dictationEngine, dictationModel, polish }) => {
      const win = window as unknown as Record<string, unknown>;
      localStorage.setItem('remoty-terminal-gpu', 'false');
      // These tests read xterm's DOM; Ghostty (the default engine) draws into a canvas.
      localStorage.setItem('remoty-terminal-engine', 'xterm');
      const listeners: Record<string, Array<(payload: unknown) => void>> = {};
      const fire = (channel: string, payload: unknown): void => {
        for (const cb of listeners[channel] ?? []) cb(payload);
      };
      const toTerminal = (text: string): void => fire('terminal-output-1', new TextEncoder().encode(text).buffer);
      const aiReports: unknown[] = [];
      const aiSends: unknown[] = [];
      win.__aiReports = aiReports;
      win.__aiSends = aiSends;

      const now = Date.now();
      const problem = {
        id: 'p1',
        hostKey: 'web-1',
        hostLabel: 'web-1',
        title: 'nginx does not start',
        status: 'open',
        inputTokens: 1200,
        outputTokens: 80,
        createdAt: now,
        updatedAt: now
      };
      const command = {
        id: 'c1',
        problemId: 'p1',
        entryId: 'a1',
        callId: 't1',
        command: 'systemctl status nginx',
        explanation: 'See why the service stopped.',
        risk,
        state: 'proposed',
        ...(approval ? { approval, approvalNote: approval === 'readOnly' ? 'Only reads.' : 'Fits what you asked for.' } : {})
      };
      const aiModes: unknown[] = [];
      win.__aiModes = aiModes;
      const ai = (e: unknown): void => fire('ai-event', e);
      let line = '';

      win.remoty = {
        invoke: (channel: string, ...args: unknown[]) => {
          switch (channel) {
            // Settings has a window of its own; here a popup with the same stub.
            case 'open_settings_window':
              window.open('/?window=settings', 'remoty-settings');
              return Promise.resolve(null);
            case 'list_hosts':
              return Promise.resolve(hosts);
            case 'terminal_open':
              setTimeout(() => toTerminal('deploy@web-1:~$ '), 0);
              return Promise.resolve(1);
            case 'terminal_write': {
              const text = String.fromCharCode(...(args[1] as number[]));
              for (const ch of text) {
                if (ch === '\r' || ch === '\n') {
                  const typed = line;
                  line = '';
                  setTimeout(() => {
                    toTerminal('\r\n');
                    if (typed === 'systemctl status nginx') {
                      toTerminal('● nginx.service - A high performance web server\r\n   Active: failed (Result: exit-code)\r\n');
                    }
                    toTerminal('deploy@web-1:~$ ');
                  }, 50);
                } else {
                  line += ch;
                  toTerminal(ch);
                }
              }
              return Promise.resolve(null);
            }
            case 'ai_problems':
              return Promise.resolve([]);
            case 'ai_settings':
              return Promise.resolve({
                provider: 'anthropic',
                replyToResult: true,
                maxOutputLines: 200,
                autoApprove,
                dictation: { engine: dictationEngine, model: dictationModel, language: '', polish, vocabulary: 'pve01\nZigbee2MQTT', voiceFilters: false },
                anthropic: { hasKey: true, defaultModel: 'claude-opus-5-5' },
                openai: { hasKey: false, defaultModel: 'gpt-5.5' },
                'claude-cli': { hasKey: false, defaultModel: '', model: 'opus' },
                'codex-cli': { hasKey: false, defaultModel: '' },
                chatgpt: { hasKey: false, defaultModel: 'gpt-5.5' }
              });
            case 'ai_transcribe': {
              const [audio, mimeType, language, , keywords] = args as [Uint8Array, string, string, string, string[]];
              win.__transcribed = { bytes: audio.byteLength, mimeType, language, keywords };
              return Promise.resolve('Prüf mal den Proxmox-Server.');
            }
            case 'ai_polish_dictation': {
              const [text, context, terms] = args as [string, string, string[]];
              win.__polished = { text, context, terms };
              return new Promise((resolve) => setTimeout(() => resolve(String(text).replace('NGX', 'nginx')), 300));
            }
            case 'ai_set_provider':
              setTimeout(() => ai({ type: 'settings', provider: args[0] }), 0);
              return Promise.resolve(null);
            case 'ai_set_auto_approve':
              aiModes.push(args[0]);
              setTimeout(() => ai({ type: 'settings', autoApprove: args[0] }), 0);
              return Promise.resolve(null);
            case 'ai_problem_create':
              setTimeout(() => ai({ type: 'problem', problem: { ...problem, title: 'New problem' } }), 0);
              return Promise.resolve({ ...problem, title: 'New problem' });
            case 'ai_send':
              aiSends.push(args);
              setTimeout(() => {
                ai({ type: 'entry', problemId: 'p1', entry: { id: 'u1', problemId: 'p1', seq: 1, createdAt: now, kind: 'user', text: 'nginx does not start' }, commands: [] });
                ai({ type: 'problem', problem });
                ai({ type: 'turnStart', problemId: 'p1' });
                ai({ type: 'text', problemId: 'p1', delta: answer });
                ai({
                  type: 'entry',
                  problemId: 'p1',
                  entry: { id: 'a1', problemId: 'p1', seq: 2, createdAt: now, kind: 'assistant', text: answer, provider: 'anthropic', model: 'm' },
                  commands: [command]
                });
                ai({ type: 'turnEnd', problemId: 'p1' });
              }, 20);
              return Promise.resolve(null);
            case 'ai_report': {
              aiReports.push(args);
              const report = args[2] as { state: string; output?: string };
              setTimeout(() => {
                ai({ type: 'command', problemId: 'p1', command: { ...command, state: report.state, output: report.output } });
                ai({ type: 'turnStart', problemId: 'p1' });
                ai({
                  type: 'entry',
                  problemId: 'p1',
                  entry: { id: 'a2', problemId: 'p1', seq: 4, createdAt: now, kind: 'assistant', text: 'nginx failed to start — check the config with `nginx -t`.', provider: 'anthropic', model: 'm' },
                  commands: []
                });
                ai({ type: 'turnEnd', problemId: 'p1' });
              }, 20);
              return Promise.resolve(null);
            }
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
      risk: opts.risk ?? 'safe',
      answer: opts.answer ?? 'Let us look at the service first.',
      approval: opts.approval ?? '',
      autoApprove: opts.autoApprove ?? 'off',
      dictationEngine: opts.dictationEngine ?? 'local',
      dictationModel: opts.dictationModel ?? 'small',
      polish: opts.polish ?? false
    }
  );
  await page.goto('/');
  await page.getByTitle('sh on web-1').click();
  await expect(page.locator('.xterm-rows')).toContainText('deploy@web-1:~$');
}

test('ask the AI, run its command with one click, and its output goes back without copying', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: 'Open the AI helper' }).click();
  const panel = page.getByTestId('ai-panel');
  await expect(panel).toContainText('What are you trying to fix on web-1?');

  await panel.getByPlaceholder('Describe the problem…').fill('nginx does not start');
  await page.keyboard.press('Enter');

  const card = panel.getByTestId('ai-command');
  await expect(card).toContainText('systemctl status nginx');
  await expect(card).toContainText('reads only');
  await expect(panel.getByRole('button', { name: 'nginx does not start' })).toBeVisible();

  await card.getByRole('button', { name: 'Run' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('Active: failed');
  await expect(card).toContainText('Ran · 2 lines');
  await expect(panel).toContainText('check the config with nginx -t');

  const reports = await page.evaluate(() => (window as unknown as Win).__aiReports);
  expect(reports).toEqual([
    ['p1', 'c1', { state: 'ran', output: '● nginx.service - A high performance web server\n   Active: failed (Result: exit-code)' }]
  ]);
});

test('with auto-approve, a read-only command runs by itself and its output goes back', async ({ page }) => {
  await boot(page, { approval: 'readOnly', autoApprove: 'readOnly' });
  await page.getByRole('button', { name: 'Open the AI helper' }).click();
  const panel = page.getByTestId('ai-panel');
  await expect(panel.getByRole('combobox', { name: 'Run commands without asking' })).toContainText('Read-only runs');

  await panel.getByPlaceholder('Describe the problem…').fill('nginx does not start');
  await page.keyboard.press('Enter');

  // No click on Run.
  await expect(page.locator('.xterm-rows')).toContainText('Active: failed');
  await expect(panel.getByTestId('ai-command')).toContainText('Ran · 2 lines');
  await expect(panel).toContainText('check the config with nginx -t');
  expect(await page.evaluate(() => (window as unknown as Win).__aiReports)).toHaveLength(1);
});

test('a card the auto check left for the user waits for a click, and the mode can be switched in the panel', async ({ page }) => {
  await boot(page, { approval: 'ask', autoApprove: 'auto' });
  await page.getByRole('button', { name: 'Open the AI helper' }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByPlaceholder('Describe the problem…').fill('nginx does not start');
  await page.keyboard.press('Enter');

  const card = panel.getByTestId('ai-command');
  await expect(card.getByTestId('ai-approval')).toContainText('Needs your click');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as Win).__aiReports)).toEqual([]);

  await panel.getByRole('combobox', { name: 'Run commands without asking' }).click();
  await page.getByRole('option', { name: /^Ask every time/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).__aiModes)).toEqual(['off']);

  // Who answers is picked in the same box.
  const model = panel.getByRole('combobox', { name: 'AI model' });
  await expect(model).toContainText('Claude · Opus 5.5');
  await model.click();
  await expect(page.getByRole('option', { name: /Claude · opus/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /AI settings/ })).toBeVisible();
});

test('hovering an answer shows copy buttons, for a code block and for the whole answer', async ({ page }) => {
  const answer = 'Check the config first:\n```bash\nnginx -t\nsudo systemctl restart nginx\n```\nThen look at the log.';
  await page.context().addInitScript(() => {
    const copies: string[] = [];
    (window as unknown as { __copies: string[] }).__copies = copies;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => (copies.push(t), Promise.resolve()), readText: () => Promise.resolve('') }
    });
  });
  await boot(page, { answer });
  await page.getByRole('button', { name: 'Open the AI helper' }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByPlaceholder('Describe the problem…').fill('nginx does not start');
  await page.keyboard.press('Enter');

  const block = panel.locator('pre', { hasText: 'nginx -t' });
  await expect(block).toBeVisible();
  const copyCode = panel.getByRole('button', { name: 'Copy code' });
  const copyAnswer = panel.getByRole('button', { name: 'Copy answer' });
  // Hidden until the pointer is over them, as in ChatGPT.
  await page.mouse.move(0, 0);
  await expect(copyCode).toHaveCSS('opacity', '0');
  await expect(copyAnswer).toHaveCSS('opacity', '0');

  await block.hover();
  await expect(copyCode).toHaveCSS('opacity', '1');
  await copyCode.click();
  await expect(panel.getByRole('button', { name: 'Copied' })).toBeVisible();

  await panel.getByText('Then look at the log.').hover();
  await expect(copyAnswer).toHaveCSS('opacity', '1');
  await copyAnswer.click();

  const copies = await page.evaluate(() => (window as unknown as { __copies: string[] }).__copies);
  expect(copies).toEqual(['nginx -t\nsudo systemctl restart nginx', answer]);
});

test('an answer is drawn as Markdown, and HTML in it stays text', async ({ page }) => {
  const answer = [
    '## Why nginx stops',
    '',
    'The **config test** fails. Check these:',
    '',
    '1. `nginx -t` shows the line',
    '2. the log in `/var/log/nginx/error.log`',
    '',
    '| Port | Used by |',
    '|---|---|',
    '| 80 | apache2 |',
    '',
    'See [the docs](https://nginx.org/en/docs/) — not <img src=x onerror="window.__xss=1"> or [this](javascript:window.__xss=2).',
    '',
    '```bash',
    'sudo systemctl stop apache2 && echo ${HOME}',
    '```'
  ].join('\n');
  await boot(page, { answer });
  await page.getByRole('button', { name: 'Open the AI helper' }).click();
  const panel = page.getByTestId('ai-panel');
  await panel.getByPlaceholder('Describe the problem…').fill('nginx does not start');
  await page.keyboard.press('Enter');

  await expect(panel.getByRole('heading', { name: 'Why nginx stops' })).toBeVisible();
  // PFM nests **bold** as two <strong>s; either way it is bold.
  await expect(panel.locator('strong', { hasText: 'config test' }).first()).toBeVisible();
  await expect(panel.locator('ol > li')).toHaveCount(2);
  await expect(panel.locator('table td', { hasText: 'apache2' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://nginx.org/en/docs/');
  await expect(panel.locator('pre', { hasText: 'echo ${HOME}' })).toBeVisible();
  // The HTML is shown as typed, and nothing in it ran.
  await expect(panel).toContainText('<img src=x onerror="window.__xss=1">');
  await expect(panel.locator('img')).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'this' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test('a dangerous command needs a second click', async ({ page }) => {
  await boot(page, { risk: 'danger' });
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+Shift+A');
  const panel = page.getByTestId('ai-panel');
  await panel.getByPlaceholder('Describe the problem…').fill('nginx does not start');
  await page.keyboard.press('Enter');

  const card = panel.getByTestId('ai-command');
  await expect(card).toContainText('dangerous');
  await card.getByRole('button', { name: 'Run' }).click();
  await expect(card.getByRole('button', { name: 'Really run?' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as Win).__aiReports)).toEqual([]);
  await card.getByRole('button', { name: 'Really run?' }).click();
  await expect(card).toContainText('Ran ·');
});

test('Ctrl+Shift+A opens and closes the panel', async ({ page }) => {
  await boot(page);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+Shift+A');
  await expect(page.getByTestId('ai-panel')).toBeVisible();
  await page.getByTestId('ai-panel').getByPlaceholder('Describe the problem…').focus();
  await page.keyboard.press('Control+Shift+A');
  await expect(page.getByTestId('ai-panel')).toHaveCount(0);
});

test('the panel is resized at its left edge, keeps that width, and double-click resets it', async ({ page }) => {
  await boot(page);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+Shift+A');
  const panel = page.getByTestId('ai-panel');
  await expect(panel).toBeVisible();
  const before = (await panel.boundingBox())!.width;

  const handle = (await page.getByTestId('ai-panel-resize').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x - 150, handle.y + handle.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(before + 100);
  const wide = (await panel.boundingBox())!.width;

  // Closed and opened again: still as wide.
  await page.keyboard.press('Control+Shift+A');
  await expect(panel).toHaveCount(0);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+Shift+A');
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(Math.round(wide));

  await page.getByTestId('ai-panel-resize').dblclick();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(Math.round(before));
});

test('Settings → AI: the key is saved and tested, never shown again', async ({ page }) => {
  await page.context().addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    const saved: unknown[] = [];
    win.__aiSaved = saved;
    let hasKey = false;
    win.remoty = {
      invoke: (channel: string, ...args: unknown[]) => {
        switch (channel) {
          // Settings has a window of its own; here a popup with the same stub.
          case 'open_settings_window':
            window.open('/?window=settings', 'remoty-settings');
            return Promise.resolve(null);
          case 'list_hosts':
            return Promise.resolve([]);
          case 'ai_settings':
            return Promise.resolve({
              provider: 'anthropic',
              replyToResult: true,
              maxOutputLines: 200,
              anthropic: { hasKey, defaultModel: 'claude-opus-5-5' },
              openai: { hasKey: false, defaultModel: 'gpt-5.5' }
            });
          case 'ai_save_settings': {
            const input = args[0] as { anthropic?: { key?: string } };
            if (input.anthropic?.key) hasKey = true;
            saved.push(input);
            return Promise.resolve(null);
          }
          case 'ai_test':
            return hasKey ? Promise.resolve('claude-opus-5-5') : Promise.reject({ message: 'no Anthropic API key yet — add one in Settings → AI' });
          default:
            return Promise.resolve(null);
        }
      },
      on: () => () => {},
      settings: { get: () => Promise.resolve(undefined), set: () => Promise.resolve() },
      openExternal: () => Promise.resolve(),
      homeDir: () => Promise.resolve('/home/user'),
      getPathForFile: () => ''
    };
  });
  await page.goto('/');
  const settings = await openSettings(page);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();

  await settings.getByRole('button', { name: 'Test the AI connection' }).click();
  await expect(settings.getByText('no Anthropic API key yet — add one in Settings → AI')).toBeVisible();

  await settings.getByLabel('Claude API key', { exact: true }).fill('sk-ant-secret');
  await pick(settings.getByLabel('Speech model', { exact: true }), 'base');
  await pick(settings.getByLabel('Spoken language'), { label: 'German' });
  await settings.getByLabel('Your words').fill('pve01, nas');
  await settings.getByTestId('ai-dictation-voice-filters').getByRole('switch').click();
  await settings.getByRole('button', { name: 'Save AI settings and test' }).click();
  await expect(settings.getByText('Connected — using claude-opus-5-5.')).toBeVisible();
  await expect(settings.getByLabel('Claude API key', { exact: true })).toHaveValue('');
  await expect(settings.getByLabel('Claude API key', { exact: true })).toHaveAttribute('placeholder', 'Saved — leave blank to keep it');
  expect(await settings.evaluate(() => (window as unknown as { __aiSaved: unknown[] }).__aiSaved)).toEqual([
    {
      provider: 'anthropic',
      replyToResult: true,
      autoApprove: 'off',
      dictation: { engine: 'local', polish: true, model: 'base', language: 'de', vocabulary: 'pve01, nas', voiceFilters: true },
      anthropic: { key: 'sk-ant-secret', keyRef: '', model: '' },
      openai: { keyRef: '', model: '' },
      'claude-cli': { model: '', path: '' },
      'codex-cli': { model: '', path: '' },
      chatgpt: { model: '' }
    }
  ]);
});

test('Settings → AI: a subscription through Claude Code shows whether it is signed in', async ({ page }) => {
  await page.context().addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    const saved: unknown[] = [];
    win.__aiSaved = saved;
    let checks = 0;
    const provider = (defaultModel: string) => ({ hasKey: false, defaultModel });
    win.remoty = {
      invoke: (channel: string, ...args: unknown[]) => {
        switch (channel) {
          // Settings has a window of its own; here a popup with the same stub.
          case 'open_settings_window':
            window.open('/?window=settings', 'remoty-settings');
            return Promise.resolve(null);
          case 'list_hosts':
            return Promise.resolve([]);
          case 'ai_settings':
            return Promise.resolve({
              provider: 'anthropic',
              replyToResult: true,
              maxOutputLines: 200,
              anthropic: provider('claude-opus-5-5'),
              openai: provider('gpt-5.5'),
              'claude-cli': provider(''),
              'codex-cli': provider('')
            });
          case 'ai_cli_status':
            checks += 1;
            return Promise.resolve({
              installed: true,
              path: '/usr/local/bin/claude',
              version: '2.1.296 (Claude Code)',
              loggedIn: checks > 1,
              detail: checks > 1 ? 'signed in (claude.ai)' : 'not signed in'
            });
          case 'ai_save_settings':
            saved.push(args[0]);
            return Promise.resolve(null);
          case 'ai_test':
            return Promise.resolve('');
          default:
            return Promise.resolve(null);
        }
      },
      on: () => () => {},
      settings: { get: () => Promise.resolve(undefined), set: () => Promise.resolve() },
      openExternal: () => Promise.resolve(),
      homeDir: () => Promise.resolve('/home/user'),
      getPathForFile: () => ''
    };
  });
  await page.goto('/');
  const settings = await openSettings(page);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();

  await settings.getByRole('button', { name: 'Subscription' }).click();
  const status = settings.getByTestId('ai-cli-status');
  await expect(status).toContainText('installed but not signed in');
  await expect(status).toContainText('claude auth login');
  await expect(settings.getByLabel('Claude API key', { exact: true })).toHaveCount(0);

  await status.getByRole('button', { name: 'Check again' }).click();
  await expect(status).toContainText('2.1.296 (Claude Code) — signed in (claude.ai)');
  await expect(settings.getByLabel('Program')).toHaveAttribute('placeholder', '/usr/local/bin/claude');

  await settings.getByRole('button', { name: 'Save AI settings and test' }).click();
  await expect(settings.getByText('Ready — Claude Code is signed in.')).toBeVisible();
  const [input] = (await settings.evaluate(() => (window as unknown as { __aiSaved: unknown[] }).__aiSaved)) as { provider: string }[];
  expect(input.provider).toBe('claude-cli');

  // OpenAI with a subscription is the Codex CLI.
  await settings.getByRole('button', { name: 'OpenAI' }).click();
  await expect(status).toContainText('ChatGPT plan through the Codex CLI');
});

test('Settings → AI: signing in to ChatGPT directly is marked experimental and can be undone', async ({ page }) => {
  await page.context().addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    const calls: string[] = [];
    const saved: unknown[] = [];
    win.__calls = calls;
    win.__aiSaved = saved;
    const provider = (defaultModel: string) => ({ hasKey: false, defaultModel });
    win.remoty = {
      invoke: (channel: string, ...args: unknown[]) => {
        calls.push(channel);
        switch (channel) {
          // Settings has a window of its own; here a popup with the same stub.
          case 'open_settings_window':
            window.open('/?window=settings', 'remoty-settings');
            return Promise.resolve(null);
          case 'list_hosts':
            return Promise.resolve([]);
          case 'ai_settings':
            return Promise.resolve({
              provider: 'anthropic',
              replyToResult: true,
              maxOutputLines: 200,
              anthropic: provider('claude-opus-5-5'),
              openai: provider('gpt-5.5'),
              'claude-cli': provider(''),
              'codex-cli': provider(''),
              chatgpt: provider('gpt-5.5')
            });
          case 'ai_chatgpt_login':
            return new Promise((resolve) => setTimeout(() => resolve({ email: 'me@example.com', plan: 'plus' }), 300));
          case 'ai_save_settings':
            saved.push(args[0]);
            return Promise.resolve(null);
          default:
            return Promise.resolve(null);
        }
      },
      on: () => () => {},
      settings: { get: () => Promise.resolve(undefined), set: () => Promise.resolve() },
      openExternal: () => Promise.resolve(),
      homeDir: () => Promise.resolve('/home/user'),
      getPathForFile: () => ''
    };
  });
  await page.goto('/');
  const settings = await openSettings(page);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();

  // Only OpenAI offers it.
  await expect(settings.getByRole('button', { name: 'ChatGPT login' })).toHaveCount(0);
  await settings.getByRole('button', { name: 'OpenAI', exact: true }).click();
  await settings.getByRole('button', { name: 'ChatGPT login' }).click();

  const box = settings.getByTestId('ai-chatgpt-login');
  await expect(box).toContainText('Experimental.');
  await expect(box).toContainText('Not signed in.');
  await box.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
  await expect(box).toContainText('Finish signing in in your browser');
  await expect(box).toContainText('Signed in as me@example.com (plus)');
  const [input] = (await settings.evaluate(() => (window as unknown as { __aiSaved: unknown[] }).__aiSaved)) as { provider: string }[];
  expect(input.provider).toBe('chatgpt');

  await box.getByRole('button', { name: 'Sign out' }).click();
  await expect(box).toContainText('Not signed in.');
  expect(await settings.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).toContain('ai_chatgpt_logout');
});

test.describe('dictation', () => {
  // Whisper is replaced by a worker that answers with fixed words, since the model comes
  // from the internet.
  async function fakeWhisper(page: Page): Promise<void> {
    await page.context().addInitScript(() => {
      const win = window as unknown as Record<string, unknown>;
      const requests: unknown[] = [];
      win.__whisper = requests;
      const RealWorker = window.Worker;
      class FakeWhisper extends EventTarget {
        onmessage: ((e: MessageEvent) => void) | null = null;
        onerror: ((e: ErrorEvent) => void) | null = null;
        postMessage(msg: { type: string; id?: number; model: string; language?: string; prompt?: string; audio?: Float32Array }): void {
          requests.push({ type: msg.type, model: msg.model, language: msg.language, prompt: msg.prompt, samples: msg.audio?.length });
          const reply = (data: unknown): void => void setTimeout(() => this.onmessage?.(new MessageEvent('message', { data })), 10);
          if (msg.type === 'load') {
            reply({ type: 'loading', model: msg.model, progress: 50, loaded: 1, total: 2 });
            reply({ type: 'ready', model: msg.model, device: 'wasm' });
          } else reply({ type: 'result', id: msg.id, text: ' Starte nginx neu. ' });
        }
        terminate(): void {}
      }
      // TinyASR: words while the audio comes, the final text at the end.
      const tiny: unknown[] = [];
      win.__tinyasr = tiny;
      class FakeTinyAsr extends EventTarget {
        onmessage: ((e: MessageEvent) => void) | null = null;
        onerror: ((e: ErrorEvent) => void) | null = null;
        audio = 0;
        postMessage(msg: { type: string; id?: number; lang?: string; pcm?: Float32Array }): void {
          if (msg.type !== 'audio') tiny.push({ type: msg.type, lang: msg.lang });
          const reply = (data: unknown): void => void setTimeout(() => this.onmessage?.(new MessageEvent('message', { data })), 5);
          if (msg.type === 'audio') {
            this.audio += msg.pcm?.length ?? 0;
            reply({ type: 'live', committed: 'Prüf mal', partial: this.audio > 8000 ? 'den Server' : '' });
          } else if (msg.type === 'finish') reply({ type: 'final', id: msg.id, text: `Prüf mal den Proxmox-Server. (${Math.round(this.audio / 1600)})` });
        }
        terminate(): void {}
      }
      window.Worker = function (url: string | URL, options?: WorkerOptions) {
        if (String(url).includes('whisper.worker')) return new FakeWhisper();
        if (String(url).includes('tinyasr.worker')) return new FakeTinyAsr();
        return new RealWorker(url, options);
      } as unknown as typeof Worker;
    });
  }

  test('dictating puts the spoken words in the message box', async ({ page }) => {
    await fakeWhisper(page);
    await boot(page);
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    const box = panel.getByPlaceholder('Describe the problem…');
    await box.fill('nginx kaputt.');

    await panel.getByTestId('ai-dictate').click();
    await expect(panel.getByTestId('ai-dictation-recording')).toBeVisible();
    await page.waitForTimeout(1200);
    await panel.getByRole('button', { name: 'Stop dictating and insert the text' }).click();

    await expect(box).toHaveValue('nginx kaputt. Starte nginx neu.');
    await expect(panel.getByTestId('ai-dictate')).toBeVisible();
    const requests = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__whisper)) as { type: string; model: string; prompt?: string; samples?: number }[];
    expect(requests.map((r) => [r.type, r.model])).toEqual([
      ['load', 'small'],
      ['transcribe', 'small']
    ]);
    // About 1.2 s at 16 kHz (the test microphone's tone fills it, so nothing is trimmed).
    expect(requests[1].samples).toBeGreaterThan(12_000);
    // Whisper is told the words to expect: the user's first, the built-in ones, the host.
    expect(requests[1].prompt).toMatch(/^pve01, Zigbee2MQTT, SSH, .*Proxmox.*, web-1\.$/);
    // Nothing is sent by itself.
    expect(await page.evaluate(() => (window as unknown as Win).__aiSends)).toEqual([]);
  });

  test('with TinyASR, the words appear while speaking and the final text replaces them', async ({ page }) => {
    await fakeWhisper(page);
    await boot(page, { dictationEngine: 'tinyasr' });
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    const box = panel.getByPlaceholder(/Describe the problem…|Listening…/);
    await box.fill('Hallo.');
    await panel.getByTestId('ai-dictate').click();
    // Live, before stopping.
    await expect(box).toHaveValue('Hallo. Prüf mal den Server', { timeout: 5000 });
    await panel.getByRole('button', { name: 'Stop dictating and insert the text' }).click();
    await expect(box).toHaveValue(/^Hallo\. Prüf mal den Proxmox-Server\. \(\d+\)$/);
    const tiny = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__tinyasr)) as { type: string; lang?: string }[];
    expect(tiny).toEqual([{ type: 'start', lang: 'en' }, { type: 'finish' }]);
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__whisper)).toEqual([]);
  });

  test('the chat AI cleans up the dictation, knowing what the chat is about', async ({ page }) => {
    await fakeWhisper(page);
    await page.context().addInitScript(() => {
      // This Whisper mishears nginx.
      const W = window.Worker;
      window.Worker = function (url: string | URL, options?: WorkerOptions) {
        const w = new (W as unknown as new (u: string | URL, o?: WorkerOptions) => Worker)(url, options);
        if (!String(url).includes('whisper.worker')) return w;
        const post = w.postMessage.bind(w);
        w.postMessage = (msg: { type: string; id?: number }) => {
          if (msg.type !== 'transcribe') return post(msg);
          setTimeout(() => w.onmessage?.(new MessageEvent('message', { data: { type: 'result', id: msg.id, text: 'Prüf die Logdatei von NGX.' } })), 10);
        };
        return w;
      } as unknown as typeof Worker;
    });
    await boot(page, { polish: true });
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    const box = panel.locator('textarea');
    await panel.getByTestId('ai-dictate').click();
    await page.waitForTimeout(1000);
    await panel.getByRole('button', { name: 'Stop dictating and insert the text' }).click();
    // The recognized text first, then the cleaned-up one.
    await expect(panel.getByTestId('ai-dictation-polishing')).toBeVisible();
    await expect(box).toHaveValue('Prüf die Logdatei von NGX.');
    await expect(box).toHaveValue('Prüf die Logdatei von nginx.');
    await expect(panel.getByTestId('ai-dictate')).toBeVisible();
    const polished = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__polished)) as { text: string; context: string; terms: string[] };
    expect(polished.text).toBe('Prüf die Logdatei von NGX.');
    expect(polished.context).toContain('Host: web-1');
    expect(polished.terms.slice(0, 3)).toEqual(['pve01', 'Zigbee2MQTT', 'SSH']);
  });

  test('discarding a live recording puts the message box back as it was', async ({ page }) => {
    await fakeWhisper(page);
    await boot(page, { dictationEngine: 'tinyasr' });
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    const box = panel.getByPlaceholder(/Describe the problem…|Listening…/);
    await box.fill('Hallo.');
    await panel.getByTestId('ai-dictate').click();
    await expect(box).toHaveValue(/Prüf mal/);
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue('Hallo.');
  });

  test('with OpenAI chosen, the recording goes to the main process instead of Whisper', async ({ page }) => {
    await fakeWhisper(page);
    await boot(page, { dictationEngine: 'openai' });
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    await panel.getByTestId('ai-dictate').click();
    await expect(panel.getByTestId('ai-dictation-recording')).toBeVisible();
    await page.waitForTimeout(1000);
    await panel.getByRole('button', { name: 'Stop dictating and insert the text' }).click();
    await expect(panel.getByPlaceholder('Describe the problem…')).toHaveValue('Prüf mal den Proxmox-Server.');
    const sent = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__transcribed)) as { bytes: number; mimeType: string; language: string; keywords: string[] };
    expect(sent.bytes).toBeGreaterThan(1000);
    expect(sent.mimeType).toContain('audio/');
    expect(sent.language).toBe('');
    expect(sent.keywords).toContain('pve01');
    expect(sent.keywords).toContain('Proxmox');
    // Whisper is not even loaded.
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__whisper)).toEqual([]);
  });

  test('Settings → AI downloads the speech model ahead of the first dictation', async ({ page }) => {
    await fakeWhisper(page);
    await page.goto('/');
    await boot(page);
    const settings = await openSettings(page);
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();
    const model = settings.getByTestId('ai-dictation-model');
    await expect(model).toContainText('Not downloaded yet');
    await model.getByRole('button', { name: 'Download the speech model' }).click();
    await expect(model).toContainText('Downloaded — dictation works offline.');
    const requests = (await settings.evaluate(() => (window as unknown as Record<string, unknown>).__whisper)) as { type: string; model: string }[];
    expect(requests.map((r) => [r.type, r.model])).toEqual([['load', 'small']]);
  });

  test('the Automatic model is small on a computer without a fitting graphics card', async ({ page }) => {
    await fakeWhisper(page);
    await page.context().addInitScript(() => {
      // No WebGPU, as on a computer whose graphics card Electron can't use.
      Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
    });
    await boot(page, { dictationModel: 'auto' });
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    await panel.getByTestId('ai-dictate').click();
    await expect(panel.getByTestId('ai-dictation-recording')).toBeVisible();
    await page.waitForTimeout(700);
    await panel.getByRole('button', { name: 'Stop dictating and insert the text' }).click();
    await expect(panel.getByTestId('ai-dictate')).toBeVisible();
    const requests = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__whisper)) as { type: string; model: string }[];
    expect(requests.map((r) => [r.type, r.model])).toEqual([
      ['load', 'small'],
      ['transcribe', 'small']
    ]);
  });

  test('Settings → AI tests the microphone: level while speaking, a verdict, and playback', async ({ page }) => {
    await fakeWhisper(page);
    await page.goto('/');
    await boot(page);
    const settings = await openSettings(page);
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI', exact: true }).click();
    const mic = settings.getByTestId('ai-mic-check');
    await mic.getByRole('button', { name: 'Test the microphone' }).click();
    await expect(mic.getByRole('meter', { name: 'Microphone level' })).toBeVisible();
    await settings.waitForTimeout(1500);
    await mic.getByRole('button', { name: 'Stop the microphone test' }).click();
    const result = mic.getByTestId('ai-mic-result');
    await expect(result).toBeVisible();
    // The test browser's fake microphone beeps: something is heard, whatever the verdict.
    expect(await result.getAttribute('data-verdict')).not.toBe('silent');
    await expect(result).toContainText(/voice -?\d+ dB, background -?\d+ dB/);
    await expect(mic.getByRole('button', { name: 'Play the recording back' })).toBeVisible();
    await expect(mic.getByRole('button', { name: 'Test the microphone' })).toHaveText(/Test again/);
  });

  test('Escape discards a recording', async ({ page }) => {
    await fakeWhisper(page);
    await boot(page);
    await page.getByRole('button', { name: 'Open the AI helper' }).click();
    const panel = page.getByTestId('ai-panel');
    const box = panel.getByPlaceholder('Describe the problem…');
    await box.click();
    await page.keyboard.press('Control+Shift+Space');
    await expect(panel.getByTestId('ai-dictation-recording')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel.getByTestId('ai-dictate')).toBeVisible();
    await expect(box).toHaveValue('');
    const requests = (await page.evaluate(() => (window as unknown as Record<string, unknown>).__whisper)) as { type: string }[];
    expect(requests.map((r) => r.type)).toEqual(['load']);
  });
});
