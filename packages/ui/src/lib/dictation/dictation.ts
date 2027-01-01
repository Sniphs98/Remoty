// Dictation in the AI panel: records the microphone, then turns the speech into text
// with Whisper on this computer (whisper.worker.ts). One worker for the whole app, so
// the model loads once and stays loaded for the next recording.

import type { AiDictationModelDto } from '$lib/bindings';
import { MODEL_REPO, type WorkerRequest, type WorkerResponse } from './protocol';
import { toMono } from './text';

const SAMPLE_RATE = 16_000;

export type LoadProgress = { progress: number; loaded: number; total: number };

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (text: string) => void; reject: (err: Error) => void }>();
const progressListeners = new Set<(p: LoadProgress | null) => void>();
const loads = new Map<AiDictationModelDto, { resolve: () => void; reject: (err: Error) => void }[]>();

function settleLoads(model: AiDictationModelDto | undefined, err?: Error): void {
  for (const [m, list] of loads) {
    if (model && m !== model) continue;
    for (const l of list) (err ? l.reject(err) : l.resolve());
    loads.delete(m);
  }
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const msg = event.data;
    if (msg.type === 'loading') for (const l of progressListeners) l({ progress: msg.progress, loaded: msg.loaded, total: msg.total });
    else if (msg.type === 'ready') {
      for (const l of progressListeners) l(null);
      settleLoads(msg.model);
    }
    else if (msg.type === 'result') {
      waiting.get(msg.id)?.resolve(msg.text);
      waiting.delete(msg.id);
    } else if (msg.type === 'error') {
      for (const l of progressListeners) l(null);
      if (msg.id === undefined) settleLoads(undefined, new Error(msg.message));
      else {
        waiting.get(msg.id)?.reject(new Error(msg.message));
        waiting.delete(msg.id);
      }
    }
  };
  worker.onerror = (event) => {
    const err = new Error(event.message || 'speech recognition stopped');
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    settleLoads(undefined, err);
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Called with the model download's progress while it loads, and `null` when it is done. */
export function onModelProgress(listener: (p: LoadProgress | null) => void): () => void {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

/** Loads the model (downloading it the first time): ahead of a recording while the user
 *  is still speaking, or from Settings. Resolves once it is ready. */
export function preloadModel(model: AiDictationModelDto): Promise<void> {
  return new Promise((resolve, reject) => {
    loads.set(model, [...(loads.get(model) ?? []), { resolve, reject }]);
    getWorker().postMessage({ type: 'load', model } satisfies WorkerRequest);
  });
}

/** Whether the model's files are already in the browser cache (Transformers.js keeps
 *  them under `transformers-cache`). */
export async function isModelCached(model: AiDictationModelDto): Promise<boolean> {
  try {
    if (!('caches' in globalThis)) return false;
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    return keys.some((r) => r.url.includes(`/${MODEL_REPO[model]}/`) && r.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}

export function transcribe(audio: Float32Array, model: AiDictationModelDto, language: string): Promise<string> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ type: 'transcribe', id, model, language, audio } satisfies WorkerRequest, [audio.buffer]);
  });
}

/** One recording from the microphone. */
export class Recording {
  private constructor(
    private stream: MediaStream,
    private recorder: MediaRecorder,
    private chunks: Blob[],
    private analyser: AnalyserNode,
    private context: AudioContext
  ) {}

  static async start(): Promise<Recording> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        throw new Error('Remoty may not use the microphone — allow it in your system settings (Privacy → Microphone).');
      }
      if (name === 'NotFoundError') throw new Error('No microphone found.');
      throw err;
    }
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.start();
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    return new Recording(stream, recorder, chunks, analyser, context);
  }

  private buffer = new Float32Array(512);

  /** How loud it is right now, 0–1, for the level meter. */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (const v of this.buffer) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.buffer.length) * 4);
  }

  private release(): void {
    for (const t of this.stream.getTracks()) t.stop();
    void this.context.close().catch(() => {});
  }

  /** Ends the recording: the compressed audio as recorded (Opus in WebM, for OpenAI). */
  async stop(): Promise<Blob> {
    const done = new Promise<void>((resolve) => (this.recorder.onstop = () => resolve()));
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    await done;
    this.release();
    return new Blob(this.chunks, { type: this.recorder.mimeType });
  }

  /** 16 kHz mono samples, as Whisper wants them. */
  static async samples(blob: Blob): Promise<Float32Array> {
    if (!blob.size) return new Float32Array();
    const decoder = new AudioContext({ sampleRate: SAMPLE_RATE });
    try {
      const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
      return toMono(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)));
    } finally {
      void decoder.close().catch(() => {});
    }
  }

  cancel(): void {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    this.release();
  }
}
