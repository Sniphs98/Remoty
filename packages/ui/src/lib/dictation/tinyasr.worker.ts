// Live dictation with tinyasr (Telegram's streaming speech recognition, vendored in ./tinyasr):
// a ~32 MB model per language group, running on the CPU in WebAssembly. Audio is pushed as
// it is recorded and the words come back while the user is still speaking — committed ones
// and a partial tail that may still change. The library does the streaming pass, the
// re-decodes, voice-activity detection and punctuation; this only moves bytes and JSON.
// Models download once from Hugging Face and stay in the Cache API.

import wasmUrl from './tinyasr/tinyasr.wasm?url';
import relaxedUrl from './tinyasr/tinyasr-relaxed.wasm?url';
import type { TinyAsrRequest, TinyAsrResponse, TinyWord } from './tinyasrProtocol';
import { chooseModel, type ModelEntry } from './tinyasrModels';

const MODELS_JSON = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models.json';
const CACHE = 'tinyasr-cache';

type Exports = {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_version(): number;
  tinyasr_clock(): number;
  tinyasr_load(asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number): number;
  tinyasr_session_new(m: number, lang: number, clock: number, beam: number, lowCpu: number, err: number, errLen: number): number;
  tinyasr_session_set_context(s: number, title: number, description: number, caption: number, score: number): void;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_finish(s: number): number;
  tinyasr_session_free(s: number): void;
};

const post = (message: TinyAsrResponse): void => (self as unknown as Worker).postMessage(message);

let x: Exports | null = null;
let vad: Uint8Array | null = null;
let entries: ModelEntry[] | null = null;
const models = new Map<string, number>(); // model URL -> tinyasr_models pointer
let session = 0;
// Words of the session so far: final ones, and the tail that may still change.
let committed: TinyWord[] = [];
let partial: TinyWord[] = [];

const mem = (): Uint8Array => new Uint8Array(x!.memory.buffer);
function str(p: number): string {
  if (!p) return '';
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}
function put(bytes: Uint8Array): [number, number] {
  const p = x!.tinyasr_alloc(bytes.length);
  mem().set(bytes, p);
  return [p, bytes.length];
}
const cstr = (s: string): [number, number] => put(new TextEncoder().encode(s + '\0'));
const free = ([p, n]: [number, number]): void => x!.tinyasr_dealloc(p, n);

async function instantiate(): Promise<Exports> {
  const get = async (url: string): Promise<ArrayBuffer> => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.arrayBuffer();
  };
  // The relaxed-SIMD build where the engine has it (same results, faster).
  let bytes = await get(relaxedUrl).catch(() => null);
  if (!bytes || !WebAssembly.validate(bytes)) bytes = await get(wasmUrl);
  const { instance } = await WebAssembly.instantiate(bytes, { env: { now: () => performance.now() / 1000 } });
  return instance.exports as unknown as Exports;
}

/** A model file, gunzipped: from the cache, else downloaded (with progress) and cached. */
async function download(url: string, onBytes?: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const cache = await caches.open(CACHE).catch(() => null);
  let res = (await cache?.match(url)) ?? null;
  if (!res) {
    const r = await fetch(url);
    if (!r.ok || !r.body) throw new Error(`${url}: ${r.status}`);
    const total = Number(r.headers.get('content-length')) || 0;
    const reader = r.body.getReader();
    const parts: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.length;
      onBytes?.(loaded, total);
    }
    const blob = new Blob(parts as BlobPart[]);
    await cache?.put(url, new Response(blob)).catch(() => {});
    res = new Response(blob);
  }
  const gz = new Uint8Array(await res.clone().arrayBuffer(), 0, 2);
  if (gz[0] !== 0x1f || gz[1] !== 0x8b) return new Uint8Array(await res.arrayBuffer());
  return new Uint8Array(await new Response(res.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

async function boot(): Promise<void> {
  x ??= await instantiate();
  if (!entries) {
    // The list changes when new models come out; a cached copy serves offline.
    const cache = await caches.open(CACHE).catch(() => null);
    let r = await fetch(MODELS_JSON).catch(() => null);
    if (r?.ok) await cache?.put(MODELS_JSON, r.clone()).catch(() => {});
    else r = (await cache?.match(MODELS_JSON)) ?? null;
    if (!r) throw new Error('could not download the TinyASR model list from huggingface.co');
    entries = (await r.json()) as ModelEntry[];
  }
  if (!vad) {
    const entry = chooseModel(entries, 'silero-vad', x.tinyasr_version());
    if (!entry) throw new Error('TinyASR: no voice detection model');
    vad = await download(entry.model);
  }
}

async function load(lang: string): Promise<number> {
  await boot();
  const entry = chooseModel(entries!, lang, x!.tinyasr_version());
  if (!entry) throw new Error(`TinyASR has no model for the language "${lang}" — pick another in Settings → AI → Dictation`);
  const have = models.get(entry.model);
  if (have) return have;
  const bytes = await download(entry.model, (loaded, total) => post({ type: 'loading', lang, progress: total ? (loaded / total) * 100 : 0 }));
  const a = put(bytes);
  const v = put(vad!);
  const err = x!.tinyasr_alloc(512);
  mem()[err] = 0;
  const m = x!.tinyasr_load(a[0], a[1], v[0], v[1], err, 512);
  free(a);
  free(v);
  const e = str(err);
  x!.tinyasr_dealloc(err, 512);
  if (!m) throw new Error(e || 'TinyASR could not load its model');
  models.set(entry.model, m);
  post({ type: 'ready', lang });
  return m;
}

function text(): { committed: string; partial: string } {
  const join = (w: TinyWord[]): string => w.map((x) => x.text).join(' ');
  return { committed: join(committed), partial: join(partial) };
}

function apply(json: number): void {
  const events = JSON.parse(str(json)) as { type: string; words?: TinyWord[]; open?: TinyWord[]; tail?: TinyWord[] }[];
  for (const e of events) {
    if (e.type === 'commit' && e.words) committed.push(...e.words);
    else if (e.type === 'replace' && e.words) committed = e.words;
    else if (e.type === 'partial') partial = [...(e.open ?? []), ...(e.tail ?? [])];
  }
}

function withPcm<T>(pcm: Float32Array, f: (p: number) => T): T {
  const p = x!.tinyasr_alloc(pcm.length * 4);
  new Float32Array(x!.memory.buffer, p, pcm.length).set(pcm);
  try {
    return f(p);
  } finally {
    x!.tinyasr_dealloc(p, pcm.length * 4);
  }
}

// Audio that came while the model was still loading; pushed once the session exists.
let pending: Float32Array[] = [];
let starting: Promise<void> | null = null;

async function start(lang: string, context: string): Promise<void> {
  const m = await load(lang);
  if (session) x!.tinyasr_session_free(session);
  committed = [];
  partial = [];
  const l = cstr(lang);
  const err = x!.tinyasr_alloc(512);
  mem()[err] = 0;
  // beam 1: greedy full-context passes, ~20% faster in WebAssembly than the default 4.
  session = x!.tinyasr_session_new(m, l[0], x!.tinyasr_clock(), 1, 0, err, 512);
  free(l);
  const e = str(err);
  x!.tinyasr_dealloc(err, 512);
  if (!session) throw new Error(e || 'TinyASR could not start');
  if (context) {
    // Biases recognition towards these words (server and tool names).
    const d = cstr(context);
    x!.tinyasr_session_set_context(session, 0, d[0], 0, 0);
    free(d);
  }
  for (const chunk of pending) withPcm(chunk, (p) => apply(x!.tinyasr_session_push(session, p, chunk.length)));
  pending = [];
  post({ type: 'live', ...text() });
}

self.onmessage = async (event: MessageEvent<TinyAsrRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'load') {
      await load(req.lang);
    } else if (req.type === 'start') {
      pending = [];
      starting = start(req.lang, req.context);
      await starting;
    } else if (req.type === 'audio') {
      if (!session) {
        pending.push(req.pcm);
        return;
      }
      withPcm(req.pcm, (p) => apply(x!.tinyasr_session_push(session, p, req.pcm.length)));
      post({ type: 'live', ...text() });
    } else if (req.type === 'finish') {
      await starting?.catch(() => {});
      if (!session) throw new Error('TinyASR did not start');
      apply(x!.tinyasr_session_finish(session));
      x!.tinyasr_session_free(session);
      session = 0;
      const t = text();
      post({ type: 'final', id: req.id, text: [t.committed, t.partial].filter(Boolean).join(' ') });
    } else if (req.type === 'cancel') {
      await starting?.catch(() => {});
      if (session) x!.tinyasr_session_free(session);
      session = 0;
      pending = [];
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({
      type: 'error',
      id: req.type === 'finish' ? req.id : undefined,
      message: /failed to fetch|network/i.test(message) ? 'could not download the TinyASR model from huggingface.co — check the internet connection (needed only the first time).' : message
    });
  }
};
