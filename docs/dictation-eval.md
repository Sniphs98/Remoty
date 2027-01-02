# Measuring dictation

Whether a speech model, a prompt or an audio setting makes dictation better is hard to tell
by feel: one good or bad sentence says little. `npm run eval:dictation` runs your own
recordings through the same code the app uses and reports the **word error rate (WER)** of
each model: wrong, missing or extra words per spoken word. Lower is better; 5 % means about
one mistake in 20 words.

## 1. Record test sentences

Make a folder, e.g. `~/dictation-tests`, and put 15–20 recordings in it, each with a `.txt`
of the same name holding exactly what you said:

```
dictation-tests/
  01-proxmox.m4a     01-proxmox.txt
  02-nginx.wav       02-nginx.txt
  …
  vocabulary.txt     (optional: your words, as in Settings → AI → Your words)
```

- Say what you would really dictate to Remoty's AI: hosts, containers, services, commands,
  German with English terms in between, and some long rambling sentences too.
- Use the microphone you dictate with, in the room you dictate in.
- Write the `.txt` the way the text *should* come out (correct spelling of Proxmox, Home
  Assistant …). If you said "äh" or restarted a sentence, leave that out: the report then
  shows how far each model is from what you meant.
- Any recorder works (Voice Memos, Windows Sound Recorder, Audacity). Formats other than WAV
  need [ffmpeg](https://ffmpeg.org/) on the PATH.

## 2. Run it

```sh
npm run eval:dictation -- ~/dictation-tests                          # small and turbo
npm run eval:dictation -- ~/dictation-tests --models small,turbo,turbo-de
npm run eval:dictation -- ~/dictation-tests --ablation               # what trimming and the prompt each bring
OPENAI_API_KEY=sk-… npm run eval:dictation -- ~/dictation-tests --openai
```

Models download from Hugging Face the first time (turbo about 1.6 GB). The run prints a
table and writes `results-<time>.md` into the folder, with every transcript under what you
said.

| Option | |
|---|---|
| `--models` | Whisper models: `tiny`, `base`, `small`, `turbo`, `turbo-de` (German fine-tune) |
| `--openai` | Also OpenAI `gpt-transcribe`, with your vocabulary as keywords |
| `--language` | Spoken language, default `de` |
| `--vocabulary <file>` | Your words; default `vocabulary.txt` in the folder |
| `--ablation` | Each model plain, with audio preparation, with the prompt, and with both (the app) |
| `--models-dir <dir>` | Load models from a folder instead of downloading |

## What it measures, and what not

- **Normalized WER** ignores case and punctuation, like published benchmarks. **Exact WER**
  counts them too ("Proxmox-Server" vs "proxmox server").
- Whisper runs on the CPU with the weights the app uses there (turbo 8-bit). With a graphics
  card the app runs turbo in half precision, which can be slightly better.
- The AI clean-up after recognition (Settings → AI → Clean up dictation) is not part of the
  run: it needs the chat's AI. Measure the recognizers first; the clean-up fixes what is left.
