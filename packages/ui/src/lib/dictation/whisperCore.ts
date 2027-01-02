// One Whisper pass with a prompt, for the worker and for scripts/dictation-eval.ts.
// Transformers.js has no `prompt_ids` for Whisper, so the prompt goes in by hand: the
// decoder starts from `<|startofprev|> words… <|startoftranscript|><|de|><|transcribe|>
// <|notimestamps|>` and the answer is what follows. Whisper takes the words as text it
// heard just before, and so spells them the same way. This works on one 30-second
// window; longer recordings go through the pipeline's chunking without a prompt.

import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';

const RATE = 16_000;
const WINDOW = 30 * RATE;
/** Whisper's decoder holds 448 tokens; the prompt may use at most half, minus one. */
const MAX_PROMPT_TOKENS = 223;

type Tokenizer = {
  encode(text: string, options?: { add_special_tokens?: boolean }): number[];
  decode(ids: number[], options?: { skip_special_tokens?: boolean }): string;
  convert_tokens_to_ids(token: string): number | undefined;
};
type Tensorish = { tolist(): unknown[] };

export async function runWhisper(pipe: AutomaticSpeechRecognitionPipeline, audio: Float32Array, language: string, prompt: string): Promise<string> {
  if (!prompt.trim() || audio.length > WINDOW) {
    const out = await pipe(audio, {
      task: 'transcribe',
      language,
      // Longer recordings are cut into overlapping 30-second windows.
      chunk_length_s: 30,
      stride_length_s: 5
    });
    return (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text).trim();
  }
  const tok = pipe.tokenizer as unknown as Tokenizer;
  const id = (t: string): number => {
    const v = tok.convert_tokens_to_ids(t);
    if (typeof v !== 'number') throw new Error(`Whisper tokenizer lacks ${t}`);
    return v;
  };
  const promptIds = tok.encode(` ${prompt.trim()}`, { add_special_tokens: false }).slice(-MAX_PROMPT_TOKENS);
  const start = [id('<|startofprev|>'), ...promptIds, id('<|startoftranscript|>'), id(`<|${language}|>`), id('<|transcribe|>'), id('<|notimestamps|>')];
  const { input_features } = (await pipe.processor(audio)) as { input_features: unknown };
  const out = (await pipe.model.generate({
    inputs: input_features,
    decoder_input_ids: start,
    max_new_tokens: 444 - start.length
  } as never)) as unknown as Tensorish;
  const rows = out.tolist() as (number | bigint)[][];
  const answer = rows[0].slice(start.length).map(Number);
  return tok.decode(answer, { skip_special_tokens: true }).trim();
}
