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
import { MODEL_REPO, type WorkerRequest, type WorkerResponse } from './protocol';

env.allowLocalModels = false;
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = { wasm: new URL(ortWasm, self.location.href).href, mjs: new URL(ortMjs, self.location.href).href };
}


type Dtypes = { encoder_model: 'fp32' | 'fp16' | 'q8' | 'q4'; decoder_model_merged: 'q4' | 'q8' };

/** The weights to load. The encoder loses too much when quantized and the decoder does
 *  not — except for large-v3-turbo, whose full encoder is 2.5 GB: half precision on a
 *  GPU that has it, 8-bit on the CPU. */
function dtypes(model: AiDictationModelDto, device: 'webgpu' | 'wasm', f16: boolean): Dtypes | null {
  if (model !== 'turbo') return { encoder_model: 'fp32', decoder_model_merged: device === 'webgpu' ? 'q4' : 'q8' };
  if (device === 'webgpu') return f16 ? { encoder_model: 'fp16', decoder_model_merged: 'q4' } : null;
  return { encoder_model: 'q8', decoder_model_merged: 'q8' };
}

const post = (message: WorkerResponse): void => (self as unknown as Worker).postMessage(message);

let current: { model: AiDictationModelDto; pipe: Promise<AutomaticSpeechRecognitionPipeline> } | null = null;

/** Whether there is a WebGPU adapter, and whether it does half precision. */
async function webGpu(): Promise<{ f16: boolean } | null> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  if (!gpu) return null;
  try {
    const adapter = await gpu.requestAdapter();
    return adapter ? { f16: adapter.features.has('shader-f16') } : null;
  } catch {
    return null;
  }
}

async function create(model: AiDictationModelDto): Promise<AutomaticSpeechRecognitionPipeline> {
  const progress_callback = (p: ProgressInfo): void => {
    if (p.status === 'progress_total') post({ type: 'loading', model, progress: p.progress, loaded: p.loaded, total: p.total });
  };
  const gpu = await webGpu();
  const onGpu = gpu ? dtypes(model, 'webgpu', gpu.f16) : null;
  if (onGpu) {
    try {
      const pipe = (await pipeline('automatic-speech-recognition', MODEL_REPO[model], {
        device: 'webgpu',
        dtype: onGpu,
        progress_callback
      })) as AutomaticSpeechRecognitionPipeline;
      post({ type: 'ready', model, device: 'webgpu' });
      return pipe;
    } catch {
      // A GPU that can't run it: the CPU can.
    }
  }
  const pipe = (await pipeline('automatic-speech-recognition', MODEL_REPO[model], {
    device: 'wasm',
    dtype: dtypes(model, 'wasm', false)!,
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

// One request at a time: a live preview and the final pass must not share the model at once.
let queue: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  queue = queue.then(() => handle(req));
};

async function handle(req: WorkerRequest): Promise<void> {
  try {
    if (req.type === 'load') {
      await load(req.model);
      return;
    }
    const pipe = await load(req.model);
    const out = await pipe(req.audio, {
      task: 'transcribe',
      language: req.language,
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
}
