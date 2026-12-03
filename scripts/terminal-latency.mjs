#!/usr/bin/env node
import { _electron } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const USAGE = `Measures terminal input latency in the built app: key press to echo, and to the frame that shows it.

  npm run build
  node scripts/terminal-latency.mjs [--engine ghostty|xterm] [--host <name>] [--tabs <n>] [--noise] [--no-gpu]

  --engine   terminal engine of the measured tab (default ghostty)
  --host     an SSH host card on the dashboard; without it a local bash tab is measured
  --tabs     extra tabs of the same kind opened first (default 0)
  --noise    the first extra tab keeps printing output while the measured tab is typed in
  --no-gpu   xterm draws without WebGL

On Linux without a display: xvfb-run -a node scripts/terminal-latency.mjs ...`;

function parseArgs(argv) {
  const opts = { engine: 'ghostty', host: undefined, tabs: 0, noise: false, gpu: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--engine') opts.engine = argv[++i];
    else if (a === '--host') opts.host = argv[++i];
    else if (a === '--tabs') opts.tabs = Number(argv[++i]);
    else if (a === '--noise') opts.noise = true;
    else if (a === '--no-gpu') opts.gpu = false;
    else {
      console.log(USAGE);
      process.exit(a === '--help' || a === '-h' ? 0 : 2);
    }
  }
  if (opts.engine !== 'ghostty' && opts.engine !== 'xterm') {
    console.error(`unknown engine: ${opts.engine}`);
    process.exit(2);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

async function openTab(win) {
  await win.getByText('Dashboard', { exact: true }).first().click();
  await win.waitForTimeout(300);
  if (opts.host === undefined) {
    await win.getByText('bash', { exact: true }).first().click();
  } else {
    const card = win.locator('div').filter({ has: win.getByText(opts.host, { exact: true }) }).filter({ has: win.getByRole('button', { name: 'sh', exact: true }) }).last();
    await card.getByRole('button', { name: 'sh', exact: true }).first().click();
  }
  await win.locator('.terminal-host:visible').waitFor();
  await win.waitForTimeout(2000);
}

function instrument() {
  const S = (window.__latency = { keys: [], outs: [], frames: [], longtasks: [] });
  window.addEventListener('keydown', (e) => S.keys.push({ k: e.ctrlKey || e.metaKey ? '' : e.key, t: performance.now() }), true);
  const decoder = new TextDecoder();
  for (let id = 0; id < 64; id++) {
    window.remoty.on(`terminal-output-${id}`, (payload) => {
      const rec = { t: performance.now(), text: decoder.decode(new Uint8Array(payload)), frame: 0, painted: 0 };
      S.outs.push(rec);
      requestAnimationFrame(() => {
        rec.frame = performance.now();
        const ch = new MessageChannel();
        ch.port1.onmessage = () => (rec.painted = performance.now());
        ch.port2.postMessage(0);
      });
    });
  }
  let last = performance.now();
  const loop = () => {
    const now = performance.now();
    S.frames.push(now - last);
    last = now;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((list) => list.getEntries().forEach((e) => S.longtasks.push(e.duration))).observe({ type: 'longtask' });
  } catch {}
}

function takeSamples() {
  const S = window.__latency;
  return { keys: S.keys.splice(0), outs: S.outs.splice(0), frames: S.frames.splice(0), longtasks: S.longtasks.splice(0) };
}

function stats(values) {
  const s = values.slice().sort((a, b) => a - b);
  if (s.length === 0) return 'n=0';
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  return `n=${s.length} median=${q(0.5)} p90=${q(0.9)} max=${s[s.length - 1].toFixed(1)}`;
}

function match(sample) {
  const echo = [], frame = [], painted = [];
  const outs = sample.outs.filter((o) => /[a-z]/.test(o.text));
  let oi = 0;
  for (const key of sample.keys) {
    if (key.k.length !== 1) continue;
    while (oi < outs.length && !(outs[oi].t >= key.t && outs[oi].text.includes(key.k))) oi++;
    if (oi >= outs.length) break;
    const o = outs[oi];
    echo.push(o.t - key.t);
    frame.push(o.frame - key.t);
    painted.push(o.painted - key.t);
  }
  return { echo: stats(echo), frame: stats(frame), painted: stats(painted) };
}

function cpuTicksByProcess() {
  const byType = {};
  let entries;
  try {
    entries = readdirSync('/proc');
  } catch {
    return undefined;
  }
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (!cmd.includes('electron')) continue;
      const type = (cmd.match(/--type=([a-z-]+)/) ?? [0, 'main'])[1];
      const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      byType[type] = (byType[type] ?? 0) + Number(fields[11]) + Number(fields[12]);
    } catch {}
  }
  return byType;
}

const sandbox = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const app = await _electron.launch({ args: [join(repo, 'packages/electron'), ...sandbox], cwd: repo });
try {
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  await win.evaluate(([engine, gpu]) => {
    localStorage.setItem('remoty-terminal-engine', engine);
    localStorage.setItem('remoty-terminal-gpu', String(gpu));
  }, [opts.engine, opts.gpu]);
  await win.reload();
  await win.waitForTimeout(1500);

  for (let i = 0; i < opts.tabs; i++) {
    await openTab(win);
    if (opts.noise && i === 0) {
      await win.locator('.terminal-host:visible').click();
      await win.keyboard.type('while :; do date; ls -la /usr/bin | head -40; sleep 0.05; done\n');
    }
  }
  await openTab(win);
  await win.locator('.terminal-host:visible').click();
  await win.keyboard.press('Control+U');
  await win.waitForTimeout(300);
  await win.evaluate(instrument);

  for (let round = 0; round < 3; round++) {
    for (const c of LETTERS) {
      await win.keyboard.press(c);
      await win.waitForTimeout(60);
    }
    await win.keyboard.press('Control+U');
    await win.waitForTimeout(150);
  }
  const single = await win.evaluate(takeSamples);

  for (let round = 0; round < 3; round++) {
    for (const c of LETTERS) {
      await win.keyboard.press(c);
      await win.waitForTimeout(25);
    }
    await win.waitForTimeout(200);
    await win.keyboard.press('Control+U');
    await win.waitForTimeout(200);
  }
  const burst = await win.evaluate(takeSamples);

  const before = cpuTicksByProcess();
  await win.waitForTimeout(5000);
  const after = cpuTicksByProcess();

  const frames = burst.frames.slice(5);
  const result = {
    engine: opts.engine,
    target: opts.host ?? 'local',
    extraTabs: opts.tabs,
    noise: opts.noise,
    gpu: opts.gpu,
    'one key at a time (ms)': match(single),
    'typing ~40 keys/s (ms)': match(burst),
    'frame interval (ms)': `${stats(frames)} over33ms=${frames.filter((f) => f > 33).length}`,
    'long tasks': `${burst.longtasks.length} (${Math.round(burst.longtasks.reduce((a, b) => a + b, 0))} ms)`
  };
  if (before && after) {
    result['cpu % over 5 s'] = Object.fromEntries(Object.keys(after).map((k) => [k, Math.round((after[k] - (before[k] ?? 0)) / 5)]));
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  await app.close();
}
