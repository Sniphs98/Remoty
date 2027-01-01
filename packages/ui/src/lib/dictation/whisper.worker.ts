// Speech-to-text for the AI panel's dictation, off the UI thread: OpenAI's Whisper
// (the ONNX builds from Hugging Face) run by Transformers.js, on the GPU through
// WebGPU where Electron offers it, else on the CPU through WebAssembly. The model is
// downloaded once from huggingface.co and then kept in the browser cache, so later
// dictation works offline. Audio never leaves this computer.

import { env, pipeline, type AutomaticSpeechRecognitionPipeline, type ProgressInfo } from '@huggingface/transformers';
// ONNX Runtime's WebAssembly files ship with the app instead of coming from a CDN.
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import type { AiDictationModelDto } from '$lib/bindings';
import type { WorkerRequest, WorkerResponse } from './protocol';

env.allowLocalModels = false;
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = { wasm: new URL(ortWasm, self.location.href).href, mjs: new URL(ortMjs, self.location.href).href };
}

const REPO: Record<AiDictationModelDto, string> = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small'
};

const post = (message: WorkerResponse): void => (self as unknown as Worker).postMessage(message);

let current: { model: AiDictationModelDto; pipe: Promise<AutomaticSpeechRecognitionPipeline> } | null = null;

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function create(model: AiDictationModelDto): Promise<AutomaticSpeechRecognitionPipeline> {
  const progress_callback = (p: ProgressInfo): void => {
    if (p.status === 'progress_total') post({ type: 'loading', model, progress: p.progress, loaded: p.loaded, total: p.total });
  };
  // The encoder loses too much when quantized; the decoder does not.
  if (await hasWebGpu()) {
    try {
      const pipe = (await pipeline('automatic-speech-recognition', REPO[model], {
        device: 'webgpu',
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        progress_callback
      })) as AutomaticSpeechRecognitionPipeline;
      post({ type: 'ready', model, device: 'webgpu' });
      return pipe;
    } catch {
      // A GPU that can't run it: the CPU can.
    }
  }
  const pipe = (await pipeline('automatic-speech-recognition', REPO[model], {
    device: 'wasm',
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    progress_callback
  })) as AutomaticSpeechRecognitionPipeline;
  post({ type: 'ready', model, device: 'wasm' });
  return pipe;
}

function load(model: AiDictationModelDto): Promise<AutomaticSpeechRecognitionPipeline> {
  if (current?.model === model) return current.pipe;
  const previous = current;
  const pipe = create(model);
  current = { model, pipe };
  // A failed load is tried again next time.
  pipe.catch(() => {
    if (current?.pipe === pipe) current = null;
  });
  void previous?.pipe.then((p) => p.dispose()).catch(() => {});
  return pipe;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'load') {
      await load(req.model);
      return;
    }
    const pipe = await load(req.model);
    const out = await pipe(req.audio, {
      task: 'transcribe',
      ...(req.language ? { language: req.language } : {}),
      // Longer recordings are cut into overlapping 30-second windows.
      chunk_length_s: 30,
      stride_length_s: 5
    });
    const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text).trim();
    post({ type: 'result', id: req.id, text });
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    const message = /failed to fetch|network|ERR_/i.test(text)
      ? 'could not download the speech model from huggingface.co — check the internet connection (needed only the first time).'
      : text;
    post({ type: 'error', id: req.type === 'transcribe' ? req.id : undefined, message });
  }
};
