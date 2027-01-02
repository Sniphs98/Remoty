// Dictation in the AI panel: records the microphone, then turns the speech into text
// with Whisper on this computer (whisper.worker.ts). One worker for the whole app, so
// the model loads once and stays loaded for the next recording.

import type { AiDictationModelDto } from '$lib/bindings';
import { prepareForWhisper } from './audio';
import { MODEL_REPO, type WhisperModel, type WorkerRequest, type WorkerResponse } from './protocol';
import { echoesPrompt } from './text';

const SAMPLE_RATE = 16_000;

export type LoadProgress = { progress: number; loaded: number; total: number };

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (text: string) => void; reject: (err: Error) => void }>();
const progressListeners = new Set<(p: LoadProgress | null) => void>();
const loads = new Map<WhisperModel, { resolve: () => void; reject: (err: Error) => void }[]>();

function settleLoads(model: WhisperModel | undefined, err?: Error): void {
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
export function preloadModel(model: WhisperModel): Promise<void> {
  return new Promise((resolve, reject) => {
    loads.set(model, [...(loads.get(model) ?? []), { resolve, reject }]);
    getWorker().postMessage({ type: 'load', model } satisfies WorkerRequest);
  });
}

/** Whether the model's files are already in the browser cache (Transformers.js keeps
 *  them under `transformers-cache`). */
export async function isModelCached(model: WhisperModel): Promise<boolean> {
  try {
    if (!('caches' in globalThis)) return false;
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    return keys.some((r) => r.url.includes(`/${MODEL_REPO[model]}/`) && r.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}

let gpuModel: Promise<WhisperModel> | null = null;

/** The model `auto` stands for on this computer: large-v3-turbo where WebGPU has half
 *  precision (the turbo encoder then runs on the graphics card in about a second), else
 *  small, which WebAssembly still runs quickly. */
export function resolveModel(model: AiDictationModelDto): Promise<WhisperModel> {
  if (model !== 'auto') return Promise.resolve(model);
  gpuModel ??= (async (): Promise<WhisperModel> => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    try {
      const adapter = await gpu?.requestAdapter();
      return adapter?.features.has('shader-f16') ? 'turbo' : 'small';
    } catch {
      return 'small';
    }
  })();
  return gpuModel;
}

/** Speech to text with Whisper. The audio is trimmed and levelled first (`audio.ts`);
 *  `prompt` lists the words to expect (`whisperPrompt`). */
export async function transcribe(audio: Float32Array, model: WhisperModel, language: string, prompt = ''): Promise<string> {
  const prepared = prepareForWhisper(audio);
  const samples = prepared === audio ? audio.slice() : prepared;
  const id = nextId++;
  const text = await new Promise<string>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ type: 'transcribe', id, model, language, prompt, audio: samples } satisfies WorkerRequest, [samples.buffer]);
  });
  return prompt && echoesPrompt(text, prompt) ? '' : text;
}

// Forwards the microphone's samples, 128 at a time, from the audio thread.
const PCM_WORKLET = `class Pcm extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('remoty-pcm', Pcm);`;

/** One recording from the microphone: 16 kHz mono samples as they come (for live
 *  recognition and Whisper), and the compressed audio (Opus in WebM, for OpenAI). */
export class Recording {
  private pcm: Float32Array[] = [];
  private pcmLength = 0;
  /** Called with each batch of new samples (about 0.1 s). */
  onPcm: ((pcm: Float32Array) => void) | null = null;

  private constructor(
    private stream: MediaStream,
    private recorder: MediaRecorder,
    private chunks: Blob[],
    private context: AudioContext
  ) {}

  /** `voiceFilters`: the browser's call filters (echo cancellation, noise suppression,
   *  automatic gain). Off, the recognizer hears the microphone as it is; the filters are
   *  made for calls and can clip syllables or pump the level. */
  static async start({ voiceFilters = false }: { voiceFilters?: boolean } = {}): Promise<Recording> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: voiceFilters, noiseSuppression: voiceFilters, autoGainControl: voiceFilters }
      });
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
    // The audio graph runs at 16 kHz: the browser resamples the microphone.
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const source = context.createMediaStreamSource(stream);
    const rec = new Recording(stream, recorder, chunks, context);
    const moduleUrl = URL.createObjectURL(new Blob([PCM_WORKLET], { type: 'text/javascript' }));
    try {
      await context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    const node = new AudioWorkletNode(context, 'remoty-pcm');
    // Batches of ~0.1 s, so live recognition isn't woken 125 times a second.
    let batch: Float32Array[] = [];
    let batchLength = 0;
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      batch.push(e.data);
      batchLength += e.data.length;
      if (batchLength < 1600) return;
      const out = concat(batch, batchLength);
      batch = [];
      batchLength = 0;
      rec.pcm.push(out);
      rec.pcmLength += out.length;
      let sum = 0;
      for (const v of out) sum += v * v;
      rec.loudness = Math.sqrt(sum / out.length);
      rec.onPcm?.(out);
    };
    source.connect(node);
    return rec;
  }

  /** RMS of the latest 0.1 s. */
  private loudness = 0;

  /** How loud it is right now, 0–1, for the level meter. */
  level(): number {
    return Math.min(1, this.loudness * 4);
  }

  /** The microphone's name as the system calls it ("MacBook Pro Microphone"). */
  deviceLabel(): string {
    return this.stream.getAudioTracks()[0]?.label ?? '';
  }

  /** The samples recorded so far (a copy). */
  samples(): Float32Array {
    return concat(this.pcm, this.pcmLength);
  }

  private release(): void {
    for (const t of this.stream.getTracks()) t.stop();
    void this.context.close().catch(() => {});
  }

  /** Ends the recording: the compressed audio, and all samples. */
  async stop(): Promise<{ blob: Blob; samples: Float32Array }> {
    const done = new Promise<void>((resolve) => (this.recorder.onstop = () => resolve()));
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    await done;
    this.onPcm = null;
    this.release();
    return { blob: new Blob(this.chunks, { type: this.recorder.mimeType }), samples: this.samples() };
  }

  cancel(): void {
    this.onPcm = null;
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    this.release();
  }
}

function concat(parts: Float32Array[], length: number): Float32Array {
  const out = new Float32Array(length);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
