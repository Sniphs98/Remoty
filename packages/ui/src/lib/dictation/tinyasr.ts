// The AI panel's side of live dictation with TinyASR (tinyasr.worker.ts): one worker for
// the app, so a loaded model stays loaded for the next recording.

import type { TinyAsrRequest, TinyAsrResponse } from './tinyasrProtocol';
import { TECH_TERMS } from './text';

/** Server and tool names a terminal user says; TinyASR leans towards them. */
export const TINYASR_CONTEXT = ['Linux', 'Server', 'Container', ...TECH_TERMS].join(' ');

export type Live = { committed: string; partial: string };

let worker: Worker | null = null;
let nextId = 1;
const finals = new Map<number, { resolve: (text: string) => void; reject: (err: Error) => void }>();
const loads = new Map<string, { resolve: () => void; reject: (err: Error) => void }[]>();
let liveListener: ((live: Live) => void) | null = null;
let errorListener: ((message: string) => void) | null = null;
const progressListeners = new Set<(progress: number | null) => void>();

function settleLoads(lang: string | undefined, err?: Error): void {
  for (const [l, list] of loads) {
    if (lang && l !== lang) continue;
    for (const w of list) (err ? w.reject(err) : w.resolve());
    loads.delete(l);
  }
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./tinyasr.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<TinyAsrResponse>) => {
    const msg = event.data;
    if (msg.type === 'loading') for (const l of progressListeners) l(msg.progress);
    else if (msg.type === 'ready') {
      for (const l of progressListeners) l(null);
      settleLoads(msg.lang);
    } else if (msg.type === 'live') liveListener?.({ committed: msg.committed, partial: msg.partial });
    else if (msg.type === 'final') {
      finals.get(msg.id)?.resolve(msg.text);
      finals.delete(msg.id);
    } else if (msg.type === 'error') {
      for (const l of progressListeners) l(null);
      const err = new Error(msg.message);
      if (msg.id !== undefined) {
        finals.get(msg.id)?.reject(err);
        finals.delete(msg.id);
      } else {
        settleLoads(undefined, err);
        errorListener?.(msg.message);
      }
    }
  };
  worker.onerror = (event) => {
    const err = new Error(event.message || 'TinyASR stopped');
    for (const f of finals.values()) f.reject(err);
    finals.clear();
    settleLoads(undefined, err);
    errorListener?.(err.message);
    worker?.terminate();
    worker = null;
  };
  return worker;
}

const send = (req: TinyAsrRequest, transfer: Transferable[] = []): void => getWorker().postMessage(req, transfer);

/** Called with the model download's progress (0–100), and `null` when done. */
export function onTinyAsrProgress(listener: (progress: number | null) => void): () => void {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

/** Downloads and loads the model for `lang` (from Settings, ahead of the first dictation). */
export function preloadTinyAsr(lang: string): Promise<void> {
  return new Promise((resolve, reject) => {
    loads.set(lang, [...(loads.get(lang) ?? []), { resolve, reject }]);
    send({ type: 'load', lang });
  });
}

/** Whether the model for `lang` is in the cache. Without the model list at hand, any
 *  cached speech model counts. */
export async function isTinyAsrCached(): Promise<boolean> {
  try {
    const cache = await caches.open('tinyasr-cache');
    return (await cache.keys()).some((r) => r.url.endsWith('.tzf.gz'));
  } catch {
    return false;
  }
}

/** A live recognition: push audio as it comes, get the text so far through `onLive`,
 *  and the final text from `finish`. */
export class TinyAsrSession {
  /** `context`: what the chat is about; its rarer words get a boost too. `vocabulary`:
   *  the user's own words, ahead of the built-in ones. */
  constructor(lang: string, context: string, vocabulary: string[], onLive: (live: Live) => void, onError: (message: string) => void) {
    liveListener = onLive;
    errorListener = onError;
    send({ type: 'start', lang, context: [vocabulary.join(' '), TINYASR_CONTEXT, context.slice(-1500)].filter(Boolean).join(' ') });
  }

  push(pcm: Float32Array): void {
    const copy = pcm.slice();
    send({ type: 'audio', pcm: copy }, [copy.buffer]);
  }

  finish(): Promise<string> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      finals.set(id, { resolve, reject });
      send({ type: 'finish', id });
    }).finally(() => this.detach()) as Promise<string>;
  }

  cancel(): void {
    send({ type: 'cancel' });
    this.detach();
  }

  private detach(): void {
    liveListener = null;
    errorListener = null;
  }
}
