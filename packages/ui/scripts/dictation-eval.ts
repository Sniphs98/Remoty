// Measures dictation on your own recordings: how many words each speech model gets
// wrong (word error rate, WER), so a change to models, prompts or audio handling is
// decided by numbers instead of by feel. See docs/dictation-eval.md.
//
//   npm run eval:dictation -- <folder> [options]
//
// The folder holds recordings (wav, mp3, m4a, webm, ogg … — anything but wav needs
// ffmpeg) and, next to each, a .txt with what was really said. It runs the same code as
// the app: audio.ts (trim, level), text.ts (vocabulary prompt), whisperCore.ts
// (Whisper with a prompt), and OpenAI's gpt-transcribe through the Electron code.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { prepareForWhisper } from '../src/lib/dictation/audio';
import { MODEL_REPO, type WhisperModel } from '../src/lib/dictation/protocol';
import { dictationTerms, echoesPrompt, whisperPrompt } from '../src/lib/dictation/text';
import { wordErrorRate } from '../src/lib/dictation/wer';
import { runWhisper } from '../src/lib/dictation/whisperCore';

const RATE = 16_000;
const AUDIO = new Set(['.wav', '.mp3', '.m4a', '.mp4', '.webm', '.ogg', '.opus', '.flac', '.aac']);

const HELP = `Usage: npm run eval:dictation -- <folder> [options]

  --models small,turbo      Whisper models to run: ${Object.keys(MODEL_REPO).join(', ')} (default: small,turbo)
  --openai                  Also run OpenAI gpt-transcribe (needs OPENAI_API_KEY)
  --language de             Spoken language (default: de)
  --vocabulary <file>       Your words, as in Settings → AI → Your words (default: <folder>/vocabulary.txt if present)
  --ablation                Each Whisper model four times: with and without audio preparation and prompt
  --models-dir <dir>        Load models from this folder instead of downloading them from huggingface.co
  --out <file>              Where the report goes (default: <folder>/results-<time>.md)
`;

type Sample = { name: string; file: string; reference: string; audio: Float32Array };
type Run = { label: string; transcribe: (s: Sample) => Promise<string> };
type Row = { run: string; sample: string; text: string; errors: number; words: number; rawErrors: number; rawWords: number; seconds: number };

function decode(file: string): Float32Array {
  try {
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ar', String(RATE), '-ac', '1', '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
    return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4).slice();
  } catch (err) {
    if (extname(file).toLowerCase() !== '.wav') throw new Error(`${basename(file)}: ffmpeg is needed for this format (${(err as Error).message})`);
    return decodeWav(readFileSync(file));
  }
}

/** PCM 16-bit or 32-bit float WAV, any rate and channel count, to 16 kHz mono. */
function decodeWav(buf: Buffer): Float32Array {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: { start: number; size: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = dv.getUint32(off + 4, true);
    if (id === 'fmt ') fmt = { format: dv.getUint16(off + 8, true), channels: dv.getUint16(off + 10, true), rate: dv.getUint32(off + 12, true), bits: dv.getUint16(off + 22, true) };
    if (id === 'data') data = { start: off + 8, size: Math.min(size, buf.length - off - 8) };
    off += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('not a WAV file');
  const bytes = fmt.bits / 8;
  const frames = Math.floor(data.size / (bytes * fmt.channels));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const p = data.start + (i * fmt.channels + c) * bytes;
      sum += fmt.format === 3 && bytes === 4 ? dv.getFloat32(p, true) : bytes === 2 ? dv.getInt16(p, true) / 32768 : 0;
    }
    mono[i] = sum / fmt.channels;
  }
  if (fmt.rate === RATE) return mono;
  const out = new Float32Array(Math.floor((frames * RATE) / fmt.rate));
  for (let i = 0; i < out.length; i++) {
    const x = (i * fmt.rate) / RATE;
    const j = Math.floor(x);
    out[i] = mono[j] + ((mono[j + 1] ?? mono[j]) - mono[j]) * (x - j);
  }
  return out;
}

function loadSamples(folder: string): Sample[] {
  const out: Sample[] = [];
  for (const name of readdirSync(folder).sort()) {
    if (!AUDIO.has(extname(name).toLowerCase())) continue;
    const txt = join(folder, `${basename(name, extname(name))}.txt`);
    if (!existsSync(txt)) {
      console.warn(`skipped ${name}: no ${basename(txt)} with what was said`);
      continue;
    }
    const file = join(folder, name);
    out.push({ name, file, reference: readFileSync(txt, 'utf8').trim(), audio: decode(file) });
  }
  return out;
}

async function loadWhisper(model: WhisperModel): Promise<AutomaticSpeechRecognitionPipeline> {
  // The weights the app uses on the CPU (WebAssembly); the graphics-card path runs turbo
  // in half precision instead, which can differ slightly.
  const big = model === 'turbo' || model === 'turbo-de';
  const dtype = big ? { encoder_model: 'q8', decoder_model_merged: 'q8' } : { encoder_model: 'fp32', decoder_model_merged: 'q8' };
  process.stdout.write(`loading ${model} (${MODEL_REPO[model]}) … `);
  const pipe = (await pipeline('automatic-speech-recognition', MODEL_REPO[model], { dtype: dtype as never })) as AutomaticSpeechRecognitionPipeline;
  console.log('ready');
  return pipe;
}

const pct = (n: number): string => `${(n * 100).toFixed(1)} %`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      models: { type: 'string', default: 'small,turbo' },
      openai: { type: 'boolean', default: false },
      language: { type: 'string', default: 'de' },
      vocabulary: { type: 'string' },
      ablation: { type: 'boolean', default: false },
      'models-dir': { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false }
    }
  });
  if (values.help || positionals.length !== 1) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  }
  const folder = resolve(positionals[0]);
  const language = values.language!;
  if (values['models-dir']) {
    env.localModelPath = resolve(values['models-dir']);
    env.allowRemoteModels = false;
  }
  const vocabFile = values.vocabulary ?? join(folder, 'vocabulary.txt');
  const vocabulary = existsSync(vocabFile) ? readFileSync(vocabFile, 'utf8') : '';
  const terms = dictationTerms(vocabulary);
  const prompt = whisperPrompt(terms);

  const samples = loadSamples(folder);
  if (!samples.length) throw new Error(`no recordings with a .txt next to them in ${folder}`);
  console.log(`${samples.length} recordings, ${(samples.reduce((n, s) => n + s.audio.length, 0) / RATE).toFixed(0)} s, language ${language}`);

  const models = values.models!.split(',').map((m) => m.trim()).filter(Boolean);
  for (const m of models) if (!(m in MODEL_REPO)) throw new Error(`unknown model ${m}: ${Object.keys(MODEL_REPO).join(', ')}`);

  const rows: Row[] = [];
  const runAll = async (run: Run): Promise<void> => {
    for (const s of samples) {
      const t0 = performance.now();
      const text = await run.transcribe(s);
      const seconds = (performance.now() - t0) / 1000;
      const norm = wordErrorRate(s.reference, text);
      const raw = wordErrorRate(s.reference, text, false);
      rows.push({ run: run.label, sample: s.name, text, errors: norm.errors, words: norm.words, rawErrors: raw.errors, rawWords: raw.words, seconds });
      console.log(`  ${run.label} · ${s.name}: ${pct(norm.rate)} (${seconds.toFixed(1)} s)`);
    }
  };

  for (const m of models as WhisperModel[]) {
    const pipe = await loadWhisper(m);
    const variants: { label: string; prep: boolean; prompt: boolean }[] = values.ablation
      ? [
          { label: `${m} plain`, prep: false, prompt: false },
          { label: `${m} +audio`, prep: true, prompt: false },
          { label: `${m} +prompt`, prep: false, prompt: true },
          { label: `${m} (app)`, prep: true, prompt: true }
        ]
      : [{ label: `${m} (app)`, prep: true, prompt: true }];
    for (const v of variants) {
      await runAll({
        label: v.label,
        transcribe: async (s) => {
          const audio = v.prep ? prepareForWhisper(s.audio) : s.audio;
          const p = v.prompt ? prompt : '';
          const text = await runWhisper(pipe, audio, language, p);
          return p && echoesPrompt(text, p) ? '' : text;
        }
      });
    }
    await pipe.dispose();
  }

  if (values.openai) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error('--openai needs OPENAI_API_KEY in the environment');
    const { transcribeWithOpenAi } = await import('../../electron/src/core/ai/transcribe');
    const mime: Record<string, string> = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac' };
    await runAll({
      label: 'openai gpt-transcribe',
      transcribe: (s) => transcribeWithOpenAi(key, new Uint8Array(readFileSync(s.file)), mime[extname(s.file).toLowerCase()] ?? 'audio/wav', language, '', terms)
    });
  }

  // Report: one line per run (errors over all words, so long sentences weigh more), then
  // every transcript under its reference.
  const runs = [...new Set(rows.map((r) => r.run))];
  const lines = [
    `# Dictation measurement, ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    '',
    `${samples.length} recordings in \`${folder}\`, language \`${language}\`, ${terms.length} vocabulary terms.`,
    'WER = wrong, missing or extra words per spoken word; lower is better. "Normalized" ignores case and punctuation;',
    '"exact" counts them too. Time is on this computer\'s CPU.',
    '',
    '| Run | WER (normalized) | WER (exact) | Time per recording |',
    '|---|---|---|---|'
  ];
  for (const run of runs) {
    const r = rows.filter((x) => x.run === run);
    const sum = (f: (x: Row) => number): number => r.reduce((n, x) => n + f(x), 0);
    lines.push(`| ${run} | ${pct(sum((x) => x.errors) / Math.max(1, sum((x) => x.words)))} | ${pct(sum((x) => x.rawErrors) / Math.max(1, sum((x) => x.rawWords)))} | ${(sum((x) => x.seconds) / r.length).toFixed(1)} s |`);
  }
  lines.push('', '## Transcripts', '');
  for (const s of samples) {
    lines.push(`### ${s.name}`, '', `- **said:** ${s.reference}`);
    for (const r of rows.filter((x) => x.sample === s.name)) lines.push(`- **${r.run}** (${pct(r.errors / Math.max(1, r.words))}): ${r.text}`);
    lines.push('');
  }
  const out = values.out ?? join(folder, `results-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.md`);
  writeFileSync(out, lines.join('\n'));
  console.log(`\n${lines.slice(6, 8 + runs.length).join('\n')}\n\nReport: ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
