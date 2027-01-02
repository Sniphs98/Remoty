// Messages between the AI panel and the speech-to-text worker (whisper.worker.ts).

import type { AiDictationModelDto } from '$lib/bindings';

/** The Hugging Face repository of each speech model (ONNX builds of OpenAI's Whisper). */
export const MODEL_REPO: Record<AiDictationModelDto, string> = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small',
  turbo: 'onnx-community/whisper-large-v3-turbo'
};

export type WorkerRequest =
  /** Loads the model ahead of time (downloads it the first time). */
  | { type: 'load'; model: AiDictationModelDto }
  /** 16 kHz mono samples; `language` is an ISO 639-1 code. */
  | { type: 'transcribe'; id: number; model: AiDictationModelDto; language: string; audio: Float32Array };

export type WorkerResponse =
  /** Download of the model files; `progress` 0–100. */
  | { type: 'loading'; model: AiDictationModelDto; progress: number; loaded: number; total: number }
  | { type: 'ready'; model: AiDictationModelDto; device: 'webgpu' | 'wasm' }
  | { type: 'result'; id: number; text: string }
  | { type: 'error'; id?: number; message: string };
