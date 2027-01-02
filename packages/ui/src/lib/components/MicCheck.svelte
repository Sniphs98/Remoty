<script lang="ts">
  // Settings → AI → Dictation: "Test microphone". Records a few seconds the way dictation
  // does (with or without the call filters, as set above), shows the level while
  // speaking, then plays the recording back and says how speech recognition will hear
  // it: too quiet, distorted, noisy, or fine.
  import { onDestroy } from 'svelte';
  import { Icon } from '$lib/theme';
  import { Recording } from '$lib/dictation/dictation';
  import { analyzeMic, MIC_ADVICE, type MicCheck } from '$lib/dictation/micCheck';

  let { voiceFilters }: { voiceFilters: boolean } = $props();

  const SECONDS = 6;
  const pill =
    'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-strong px-4 py-1.5 text-sm text-fg transition hover:bg-accent hover:text-accent-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

  let phase = $state<'idle' | 'recording' | 'done'>('idle');
  let level = $state(0);
  let left = $state(SECONDS);
  let device = $state('');
  let result = $state<MicCheck | null>(null);
  let error = $state('');
  let audioUrl = $state('');
  let playing = $state(false);
  let player: HTMLAudioElement | null = null;
  let recording: Recording | null = null;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearAudio(): void {
    player?.pause();
    playing = false;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = '';
  }

  async function start(): Promise<void> {
    error = '';
    result = null;
    clearAudio();
    try {
      recording = await Recording.start({ voiceFilters });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      return;
    }
    device = recording.deviceLabel();
    phase = 'recording';
    const began = performance.now();
    const tick = (): void => {
      if (!recording) return;
      level = recording.level();
      left = Math.max(0, Math.ceil(SECONDS - (performance.now() - began) / 1000));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    timer = setTimeout(() => void stop(), SECONDS * 1000);
  }

  async function stop(): Promise<void> {
    const rec = recording;
    if (!rec) return;
    recording = null;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    level = 0;
    const { blob, samples } = await rec.stop();
    result = analyzeMic(samples);
    audioUrl = blob.size ? URL.createObjectURL(blob) : '';
    phase = 'done';
  }

  async function play(): Promise<void> {
    if (!audioUrl) return;
    if (playing) {
      player?.pause();
      playing = false;
      return;
    }
    player = new Audio(audioUrl);
    player.onended = () => (playing = false);
    playing = true;
    await player.play().catch(() => (playing = false));
  }

  onDestroy(() => {
    recording?.cancel();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    clearAudio();
  });

  const fmt = (v: number): string => `${Math.round(v)} dB`;
</script>

<div class="space-y-2" data-testid="ai-mic-check">
  <div class="flex flex-wrap items-center gap-2">
    {#if phase === 'recording'}
      <button type="button" class={pill} onclick={() => void stop()} aria-label="Stop the microphone test">
        <Icon name="stop" size={14} />
        Stop ({left} s)
      </button>
      <span class="h-2 w-40 overflow-hidden rounded-full bg-surface-inset" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={1} aria-valuenow={level}>
        <span class="block h-full rounded-full bg-accent transition-[width] duration-75" style="width: {Math.round(Math.min(1, level) * 100)}%"></span>
      </span>
      <span class="text-xs text-muted">Say a sentence as you would dictate it, then pause a moment.</span>
    {:else}
      <button type="button" class={pill} onclick={() => void start()} aria-label="Test the microphone">
        <Icon name="mic" size={14} />
        {phase === 'done' ? 'Test again' : 'Test microphone'}
      </button>
      {#if audioUrl}
        <button type="button" class={pill} onclick={() => void play()} aria-label={playing ? 'Stop playback' : 'Play the recording back'}>
          <Icon name={playing ? 'stop' : 'play'} size={14} />
          {playing ? 'Stop' : 'Listen'}
        </button>
      {/if}
    {/if}
  </div>
  {#if error}
    <p class="text-xs text-status-crit">{error}</p>
  {/if}
  {#if result && phase === 'done'}
    {@const advice = MIC_ADVICE[result.verdict]}
    <div class="space-y-0.5 text-xs" data-testid="ai-mic-result" data-verdict={result.verdict}>
      <p class="flex items-center gap-1.5 font-medium {advice.ok ? 'text-status-ok' : 'text-status-warn'}">
        <Icon name={advice.ok ? 'check' : 'shield'} size={12} />{advice.title}
      </p>
      <p class="text-muted">{advice.tip}</p>
      <p class="text-faint">
        {device ? `${device} · ` : ''}voice {fmt(result.speechDb)}, background {fmt(result.noiseDb)}, {Math.round(result.snrDb)} dB apart{voiceFilters ? ' · call filters on' : ''}
      </p>
    </div>
  {/if}
</div>
