// Messages between the AI panel and the TinyASR worker (tinyasr.worker.ts).

export type TinyWord = { text: string; start: number; end: number };

export type TinyAsrRequest =
  /** Downloads and loads the model for `lang` ahead of time. */
  | { type: 'load'; lang: string }
  /** A new recording: recognition in `lang`, biased towards the words in `context`. */
  | { type: 'start'; lang: string; context: string }
  /** 16 kHz mono samples, as they are recorded. */
  | { type: 'audio'; pcm: Float32Array }
  | { type: 'finish'; id: number }
  | { type: 'cancel' };

export type TinyAsrResponse =
  | { type: 'loading'; lang: string; progress: number }
  | { type: 'ready'; lang: string }
  /** The text so far: final words, and the tail that may still change. */
  | { type: 'live'; committed: string; partial: string }
  | { type: 'final'; id: number; text: string }
  | { type: 'error'; id?: number; message: string };
