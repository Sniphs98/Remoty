// Messages between the AI panel and the speech-to-text worker (whisper.worker.ts).

import type { AiDictationModelDto } from '$lib/bindings';

export type WorkerRequest =
  /** Loads the model ahead of time (downloads it the first time). */
  | { type: 'load'; model: AiDictationModelDto }
  /** 16 kHz mono samples; `language` '' lets Whisper detect it. */
  | { type: 'transcribe'; id: number; model: AiDictationModelDto; language: string; audio: Float32Array };

export type WorkerResponse =
  /** Download of the model files; `progress` 0–100. */
  | { type: 'loading'; model: AiDictationModelDto; progress: number; loaded: number; total: number }
  | { type: 'ready'; model: AiDictationModelDto; device: 'webgpu' | 'wasm' }
  | { type: 'result'; id: number; text: string }
  | { type: 'error'; id?: number; message: string };
