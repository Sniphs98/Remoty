// Messages between the AI panel and the speech-to-text worker (whisper.worker.ts).

import type { AiDictationModelDto } from '$lib/bindings';

/** A Whisper model the worker can load: the setting minus `auto`, which the panel
 *  resolves first (`resolveModel`). */
export type WhisperModel = Exclude<AiDictationModelDto, 'auto'>;

/** The Hugging Face repository of each speech model (ONNX builds of OpenAI's Whisper). */
export const MODEL_REPO: Record<WhisperModel, string> = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small',
  turbo: 'onnx-community/whisper-large-v3-turbo',
  // primeline's German fine-tune of large-v3-turbo; same files and sizes as turbo.
  'turbo-de': 'onnx-community/whisper-large-v3-turbo-german-ONNX'
};

export type WorkerRequest =
  /** Loads the model ahead of time (downloads it the first time). */
  | { type: 'load'; model: WhisperModel }
  /** 16 kHz mono samples; `language` is an ISO 639-1 code; `prompt` is the words to
   *  expect (Whisper's "previous text"), empty for none. */
  | { type: 'transcribe'; id: number; model: WhisperModel; language: string; prompt: string; audio: Float32Array };

export type WorkerResponse =
  /** Download of the model files; `progress` 0–100. */
  | { type: 'loading'; model: WhisperModel; progress: number; loaded: number; total: number }
  | { type: 'ready'; model: WhisperModel; device: 'webgpu' | 'wasm' }
  | { type: 'result'; id: number; text: string }
  | { type: 'error'; id?: number; message: string };
