<script lang="ts">
  // The AI helper next to a terminal tab (docs/concepts/ai-integration.md). A chat about
  // one *problem* on this host, kept across sessions: the AI proposes commands as cards,
  // a click runs one in this terminal, and its output goes back to the AI by itself — no
  // copying between terminal and chat. Problems are listed per host; "New" starts another,
  // and an older one can be picked up again from the list at any time.
  import { onMount, tick } from 'svelte';
  import { Icon } from '$lib/theme';
  import { events, type AiAutoApproveDto, type AiProviderDto, type AiSettingsDto, type AiCommandDto, type AiEntryDto, type AiProblemDto, type AiShellContextDto } from '$lib/bindings';
  import {
    aiCancel,
    aiContinue,
    aiProblem,
    aiProblemCreate,
    aiProblemDelete,
    aiProblemUpdate,
    aiProblems,
    aiReport,
    aiSend,
    aiSetAutoApprove,
    aiSetProvider,
    aiSettings,
    aiTranscribe
  } from '$lib/ipc/commands';
  import { lastError } from '$lib/stores/notifications';
  import { openSettingsWindow } from '$lib/settingsWindow';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import AiCommandCard from './AiCommandCard.svelte';
  import type { CaptureResult } from './aiCapture';
  import { relativeDay } from './aiText';
  import AiMarkdown from './AiMarkdown.svelte';
  import Select from '$lib/components/Select.svelte';
  import { AUTO_APPROVE_CHIP_OPTIONS, AUTO_APPROVE_HINT, nextToRunAlone } from './aiApproval';
  import { providerOptions } from './aiProviders';
  import { onModelProgress, preloadModel, Recording, transcribe, type LoadProgress } from '$lib/dictation/dictation';
  import { formatElapsed, insertDictation, isNoise, resolveLanguage } from '$lib/dictation/text';

  let {
    hostKey,
    hostLabel,
    sessionKey,
    shell,
    runCommand,
    insertCommand,
    onClose,
    seed
  }: {
    hostKey: string;
    hostLabel: string;
    /** This terminal session; a problem continued from another one gets a note. */
    sessionKey: string;
    /** Where the commands run, asked when a problem starts. */
    shell: () => AiShellContextDto;
    runCommand: (command: string, signal: AbortSignal) => Promise<CaptureResult>;
    insertCommand: (command: string) => void;
    onClose: () => void;
    /** Text to put in the message box (a command block's "Ask the AI"); a new object
     *  each time, so the same text can be put there twice. */
    seed?: { text: string } | null;
  } = $props();

  let problems = $state<AiProblemDto[]>([]);
  let problem = $state<AiProblemDto | null>(null);
  let entries = $state<AiEntryDto[]>([]);
  let commands = $state<AiCommandDto[]>([]);
  let running = $state(false);
  let streamed = $state('');
  let error = $state('');
  let view = $state<'chat' | 'list'>('chat');
  let draft = $state('');
  $effect(() => {
    if (!seed) return;
    draft = seed.text;
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(draft.length, draft.length);
    });
  });
  let sending = $state(false);
  let capturing = $state<{ commandId: string; controller: AbortController } | null>(null);
  let renaming = $state(false);
  let titleDraft = $state('');
  let resumedFrom = $state<number | null>(null);
  let scroller: HTMLDivElement | undefined = $state();
  let input: HTMLTextAreaElement | undefined = $state();
  let autoApprove = $state<AiAutoApproveDto>('off');
  let settings = $state<AiSettingsDto | null>(null);
  const SETTINGS_ITEM = '__settings';
  // Picking "AI settings…" only opens them: redrawing the chip puts the model back.
  let modelChipKey = $state(0);
  const models = $derived(settings ? [...providerOptions(settings), { value: SETTINGS_ITEM, label: 'AI settings…', description: 'Add a provider or change the model.' }] : []);
  // Cards that came in while this panel was open. Only those may run by themselves: a
  // card left over from another day waits for a click.
  const live = new Set<string>();

  // Dictation: the microphone button records, Whisper on this computer turns it into text
  // at the caret. Nothing is sent by itself.
  let dictation = $state<'idle' | 'recording' | 'transcribing'>('idle');
  let recording: Recording | null = null;
  let recordStart = 0;
  let elapsed = $state(0);
  let level = $state(0);
  let meterFrame = 0;
  let modelLoad = $state<LoadProgress | null>(null);

  async function startDictation(): Promise<void> {
    if (dictation !== 'idle') return;
    error = '';
    const { model, engine } = settings?.dictation ?? { model: 'small' as const, engine: 'local' as const };
    try {
      recording = await Recording.start();
    } catch (e) {
      error = message(e);
      return;
    }
    dictation = 'recording';
    recordStart = performance.now();
    elapsed = 0;
    if (engine !== 'openai') {
      preloadModel(model).catch(() => {
        // Reported by the transcription that follows.
      });
    }
    const tickMeter = (): void => {
      if (!recording) return;
      elapsed = performance.now() - recordStart;
      level = recording.level();
      meterFrame = requestAnimationFrame(tickMeter);
    };
    meterFrame = requestAnimationFrame(tickMeter);
  }

  function endMeter(): void {
    cancelAnimationFrame(meterFrame);
    level = 0;
  }

  async function finishDictation(): Promise<void> {
    const rec = recording;
    if (!rec || dictation !== 'recording') return;
    recording = null;
    endMeter();
    dictation = 'transcribing';
    const { model, language, engine } = settings?.dictation ?? { model: 'small' as const, language: '', engine: 'local' as const };
    const seconds = (performance.now() - recordStart) / 1000;
    try {
      const blob = await rec.stop();
      // Under half a second: a misclick, nothing to hear.
      if (seconds < 0.5 || !blob.size) return;
      let text: string;
      if (engine === 'openai') {
        // OpenAI detects the language well; a chosen one still helps.
        text = await aiTranscribe(new Uint8Array(await blob.arrayBuffer()), blob.type, language);
      } else {
        const audio = await Recording.samples(blob);
        if (audio.length < 8000) return;
        text = await transcribe(audio, model, resolveLanguage(language, navigator.language));
      }
      if (isNoise(text)) return;
      const el = input;
      const start = el?.selectionStart ?? draft.length;
      const end = el?.selectionEnd ?? draft.length;
      const next = insertDictation(draft, start, end, text);
      draft = next.value;
      await tick();
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    } catch (e) {
      error = `Dictation failed: ${message(e)}`;
    } finally {
      dictation = 'idle';
    }
  }

  function cancelDictation(): void {
    recording?.cancel();
    recording = null;
    endMeter();
    dictation = 'idle';
  }

  function toggleDictation(): void {
    if (dictation === 'idle') void startDictation();
    else if (dictation === 'recording') void finishDictation();
  }

  const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const commandsOf = (entryId: string): AiCommandDto[] => commands.filter((c) => c.entryId === entryId && c.state !== 'invalid');
  const pending = $derived(commands.filter((c) => c.state === 'proposed'));
  const last = $derived(entries[entries.length - 1]);
  // Results (or a message) the AI has not answered: after a failed request, or when it
  // shouldn't answer right after a command ran.
  const canContinue = $derived(!running && !!last && last.kind !== 'assistant' && pending.length === 0);
  const autoNext = $derived(problem && problem.status === 'open' ? nextToRunAlone(commands, autoApprove, live) : undefined);

  // Auto-approve: run the next card the engine marked as fine, one at a time, in order.
  $effect(() => {
    const next = autoNext;
    if (next && live.has(next.id) && !capturing && !running) void run(next);
  });

  async function changeProvider(value: string): Promise<void> {
    if (!settings) return;
    if (value === SETTINGS_ITEM) {
      modelChipKey++;
      openAiSettings();
      return;
    }
    try {
      await aiSetProvider(value as AiProviderDto);
      settings = { ...settings, provider: value as AiProviderDto };
    } catch (e) {
      error = message(e);
    }
  }

  async function changeAutoApprove(mode: string): Promise<void> {
    try {
      await aiSetAutoApprove(mode as AiAutoApproveDto);
    } catch (e) {
      error = message(e);
    }
  }

  async function loadSettings(): Promise<void> {
    try {
      const s = await aiSettings();
      if (!s) return;
      settings = s;
      autoApprove = s.autoApprove ?? 'off';
    } catch {
      // No Electron bridge (tests).
    }
  }

  function openAiSettings(): void {
    void openSettingsWindow('ai').catch((e) => lastError.set(message(e)));
  }

  async function scrollDown(): Promise<void> {
    await tick();
    scroller?.scrollTo({ top: scroller.scrollHeight });
  }

  async function refreshList(): Promise<void> {
    try {
      problems = await aiProblems(hostKey);
    } catch (e) {
      error = message(e);
    }
  }

  async function open(id: string): Promise<void> {
    try {
      const detail = await aiProblem(id);
      problem = detail.problem;
      entries = detail.entries;
      commands = detail.commands;
      running = detail.running;
      streamed = '';
      error = '';
      view = 'chat';
      resumedFrom = detail.problem.lastSessionKey && detail.problem.lastSessionKey !== sessionKey && entries.length ? detail.problem.updatedAt : null;
      await scrollDown();
    } catch (e) {
      error = message(e);
    }
  }

  function startNew(): void {
    problem = null;
    entries = [];
    commands = [];
    running = false;
    streamed = '';
    error = '';
    resumedFrom = null;
    view = 'chat';
    void tick().then(() => input?.focus());
  }

  onMount(() => {
    let off: (() => void) | undefined;
    let gone = false;
    events.aiEvent
      .listen(({ payload: e }) => {
        if (e.type === 'settings') {
          if (e.autoApprove) autoApprove = e.autoApprove;
          // Settings saved elsewhere: the model names may have changed too.
          void loadSettings();
          return;
        }
        if (e.type === 'problem') {
          if (e.problem.hostKey === hostKey) {
            problems = [e.problem, ...problems.filter((p) => p.id !== e.problem.id)].sort((a, b) => b.updatedAt - a.updatedAt);
          }
          if (problem?.id === e.problem.id) problem = e.problem;
          return;
        }
        if (e.problemId !== problem?.id) return;
        switch (e.type) {
          case 'turnStart':
            running = true;
            streamed = '';
            error = '';
            break;
          case 'text':
            streamed += e.delta;
            void scrollDown();
            break;
          case 'entry':
            for (const c of e.commands) live.add(c.id);
            if (!entries.some((x) => x.id === e.entry.id)) entries = [...entries, e.entry];
            commands = [...commands.filter((c) => !e.commands.some((n) => n.id === c.id)), ...e.commands];
            if (e.entry.kind === 'assistant') streamed = '';
            void scrollDown();
            break;
          case 'command':
            commands = commands.map((c) => (c.id === e.command.id ? e.command : c));
            break;
          case 'turnEnd':
            running = false;
            streamed = '';
            break;
          case 'error':
            error = e.message;
            break;
        }
      })
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => {
        // No Electron bridge (tests).
      });

    void loadSettings();
    const offProgress = onModelProgress((p) => (modelLoad = p));

    void (async () => {
      await refreshList();
      // Pick up where this host's most recent open problem left off.
      const recent = problems.find((p) => p.status === 'open');
      if (recent) await open(recent.id);
      else input?.focus();
    })();

    return () => {
      gone = true;
      off?.();
      offProgress();
      capturing?.controller.abort();
      cancelDictation();
    };
  });

  async function send(): Promise<void> {
    const text = draft.trim();
    if (!text || sending || running) return;
    sending = true;
    error = '';
    try {
      if (!problem) {
        problem = await aiProblemCreate(hostKey, shell());
        entries = [];
        commands = [];
      }
      await aiSend(problem.id, { text, sessionKey });
      draft = '';
      resumedFrom = null;
    } catch (e) {
      error = message(e);
    } finally {
      sending = false;
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (dictation === 'recording' && event.key === 'Escape') {
      event.preventDefault();
      cancelDictation();
      return;
    }
    // Ctrl+Shift+Space (⌘⇧Space on macOS): start or finish dictating.
    if (event.code === 'Space' && event.shiftKey && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      toggleDictation();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  async function run(c: AiCommandDto): Promise<void> {
    if (capturing || !problem) return;
    // Once started, by a click or by itself, a card never runs by itself again.
    live.delete(c.id);
    const controller = new AbortController();
    capturing = { commandId: c.id, controller };
    const problemId = problem.id;
    try {
      const result = await runCommand(c.command, controller.signal);
      await aiReport(problemId, c.id, { state: 'ran', output: result.output, note: result.note });
    } catch (e) {
      error = message(e);
    } finally {
      capturing = null;
    }
  }

  async function skip(c: AiCommandDto): Promise<void> {
    if (!problem) return;
    try {
      await aiReport(problem.id, c.id, { state: 'skipped' });
    } catch (e) {
      error = message(e);
    }
  }

  async function insert(c: AiCommandDto): Promise<void> {
    insertCommand(c.command);
  }

  async function continueProblem(): Promise<void> {
    if (!problem) return;
    try {
      await aiContinue(problem.id);
    } catch (e) {
      error = message(e);
    }
  }

  async function stop(): Promise<void> {
    if (problem) await aiCancel(problem.id).catch(() => {});
  }

  async function setStatus(status: 'open' | 'solved'): Promise<void> {
    if (!problem) return;
    await aiProblemUpdate(problem.id, { status }).catch((e) => (error = message(e)));
  }

  async function rename(): Promise<void> {
    renaming = false;
    const title = titleDraft.trim();
    if (!problem || !title || title === problem.title) return;
    await aiProblemUpdate(problem.id, { title }).catch((e) => (error = message(e)));
  }

  async function remove(p: AiProblemDto): Promise<void> {
    try {
      await aiProblemDelete(p.id);
      problems = problems.filter((x) => x.id !== p.id);
      if (problem?.id === p.id) startNew();
    } catch (e) {
      error = message(e);
    }
  }

  const iconBtn =
    'grid h-7 w-7 place-items-center rounded-full text-muted transition hover:bg-surface-well hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const chip =
    'h-7 max-w-[11rem] rounded-full px-2.5 text-xs font-medium text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus data-[state=open]:bg-surface-inset data-[state=open]:text-fg';
  const sendBtn =
    'grid h-7 w-7 place-items-center rounded-full bg-accent text-accent-fg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const pill =
    'inline-flex items-center gap-1 rounded-full border border-default px-2.5 py-1 text-xs font-medium text-muted transition hover:border-strong hover:bg-accent hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<aside class="flex h-full w-full flex-col bg-surface-panel" aria-label="AI helper" data-testid="ai-panel">
  <header class="flex items-center gap-1 border-b border-default px-3 py-2">
    <span class="text-accent"><Icon name="sparkle" size={15} /></span>
    {#if view === 'list'}
      <p class="min-w-0 flex-1 truncate text-sm font-medium">Problems on {hostLabel}</p>
    {:else if renaming && problem}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="min-w-0 flex-1 rounded-md bg-surface-well px-2 py-0.5 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
        bind:value={titleDraft}
        autofocus
        onblur={() => void rename()}
        onkeydown={(e) => {
          if (e.key === 'Enter') void rename();
          if (e.key === 'Escape') renaming = false;
        }}
      />
    {:else}
      <button
        type="button"
        class="min-w-0 flex-1 truncate text-left text-sm font-medium"
        title={problem ? 'Rename' : undefined}
        disabled={!problem}
        onclick={() => {
          titleDraft = problem?.title ?? '';
          renaming = true;
        }}
      >
        {problem?.title ?? 'New problem'}
      </button>
    {/if}
    <button type="button" class={iconBtn} title="New problem" aria-label="New problem" onclick={startNew}><Icon name="plus" size={15} /></button>
    <button
      type="button"
      class="{iconBtn} {view === 'list' ? 'bg-surface-well text-fg' : ''}"
      title="Problems on this host"
      aria-label="Problems on this host"
      aria-pressed={view === 'list'}
      onclick={() => {
        view = view === 'list' ? 'chat' : 'list';
        if (view === 'list') void refreshList();
      }}><Icon name="list" size={15} /></button
    >
    <button type="button" class={iconBtn} title="Close (Ctrl+Shift+A)" aria-label="Close the AI helper" onclick={onClose}><Icon name="close" size={15} /></button>
  </header>

  {#if view === 'list'}
    <div class="min-h-0 flex-1 overflow-y-auto p-2">
      {#if problems.length === 0}
        <p class="p-3 text-sm text-muted">No problems on {hostLabel} yet.</p>
      {/if}
      <ul class="space-y-1">
        {#each problems as p (p.id)}
          <li class="group flex items-center gap-1 rounded-lg hover:bg-surface-well {problem?.id === p.id ? 'bg-surface-well' : ''}">
            <button type="button" class="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left" onclick={() => void open(p.id)}>
              <span class={p.status === 'solved' ? 'text-status-ok' : 'text-accent'}>
                {#if p.status === 'solved'}<Icon name="check" size={13} />{:else}<span class="mx-1 inline-block h-1.5 w-1.5 rounded-full bg-current"></span>{/if}
              </span>
              <span class="min-w-0 flex-1 truncate text-sm">{p.title}</span>
              <span class="shrink-0 text-[11px] text-faint">{relativeDay(p.updatedAt)}</span>
            </button>
            <button
              type="button"
              class="{iconBtn} mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              title="Delete"
              aria-label="Delete {p.title}"
              onclick={() => void remove(p)}><Icon name="trash" size={13} /></button
            >
          </li>
        {/each}
      </ul>
    </div>
  {:else}
    <div bind:this={scroller} class="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
      {#if !problem && entries.length === 0}
        <div class="space-y-2 px-1 pt-2 text-sm text-muted">
          <p class="text-fg">What are you trying to fix on {hostLabel}?</p>
          <p class="text-xs">
            The AI proposes commands as cards. <span class="text-fg">Run</span> types one into this terminal and sends its
            output back{autoApprove === 'off' ? ' — nothing runs without your click.' : '.'}
          </p>
          {#if autoApprove !== 'off'}
            <p class="text-xs">{AUTO_APPROVE_HINT[autoApprove]}</p>
          {/if}
        </div>
      {/if}
      {#if resumedFrom}
        <p class="rounded-lg bg-surface-well px-2.5 py-1.5 text-xs text-muted">
          Continuing from {relativeDay(resumedFrom)}. The AI will be told this is a new session.
        </p>
      {/if}

      {#each entries as entry (entry.id)}
        {#if entry.kind === 'user'}
          <div class="group/msg ml-8">
            <div class="select-text whitespace-pre-wrap break-words rounded-xl bg-surface-well px-3 py-2 text-sm text-fg">{entry.text}</div>
            <div class="mt-0.5 flex justify-end">
              <CopyButton text={entry.text} label="Copy message" class="opacity-0 group-hover/msg:opacity-100" />
            </div>
          </div>
        {:else if entry.kind === 'assistant'}
          <div class="group/msg space-y-2">
            {#if entry.text.trim()}
              <div class="select-text break-words text-sm text-fg">
                <AiMarkdown text={entry.text} />
              </div>
              <div class="-mt-1 flex">
                <CopyButton text={entry.text} label="Copy answer" class="opacity-0 group-hover/msg:opacity-100" />
              </div>
            {/if}
            {#if entry.notice}<p class="text-xs text-status-warn">{entry.notice}</p>{/if}
            {#each commandsOf(entry.id) as c (c.id)}
              <AiCommandCard
                command={c}
                capturing={capturing?.commandId === c.id}
                blocked={capturing !== null}
                onRun={() => void run(c)}
                onInsert={() => void insert(c)}
                onSkip={() => void skip(c)}
                onStopWaiting={() => capturing?.controller.abort()}
              />
            {/each}
          </div>
        {/if}
      {/each}

      {#if running}
        <div class="select-text break-words text-sm text-fg">
          {#if streamed}<AiMarkdown text={streamed} />{/if}<span class="ml-0.5 inline-block h-3 w-1.5 animate-pulse rounded-sm bg-[var(--accent)] align-middle"></span>
          <!-- Until the first words arrive; the Codex CLI sends its answer only when done. -->
          {#if !streamed}<span class="ml-1.5 text-xs text-faint">Thinking…</span>{/if}
        </div>
      {/if}
      {#if pending.length > 1 && !running}
        <p class="text-xs text-faint">Run or skip each card — the AI answers once all of them are done.</p>
      {/if}
      {#if error}
        <p class="select-text text-xs text-status-crit" role="alert">
          {error}
          {#if /Settings → AI/.test(error)}
            <button type="button" class="ml-1 underline decoration-dotted" onclick={openAiSettings}>Open Settings</button>
          {/if}
        </p>
      {/if}
      {#if canContinue}
        <button type="button" class={pill} onclick={() => void continueProblem()}>
          <Icon name="play" size={11} />
          Continue
        </button>
      {/if}
    </div>

    <div class="border-t border-default p-2">
      {#if problem}
        <div class="mb-1.5 flex items-center gap-2 px-1 text-[11px] text-faint">
          {#if problem.status === 'solved'}
            <span class="text-status-ok">Solved</span>
            <button type="button" class="underline decoration-dotted hover:text-fg" onclick={() => void setStatus('open')}>Reopen</button>
          {:else}
            <button type="button" class="underline decoration-dotted hover:text-fg" onclick={() => void setStatus('solved')}>Mark as solved</button>
          {/if}
          <span class="ml-auto" title="Tokens sent and received for this problem">
            {Math.round((problem.inputTokens + problem.outputTokens) / 1000)}k tokens
          </span>
        </div>
      {/if}
      <!-- The composer: what to write, then who answers and what may run alone, as chips
           in the same box (shadcn-svelte Selects), with send on the right. -->
      <div class="rounded-xl border border-default bg-surface-well p-1.5 transition focus-within:border-strong focus-within:ring-2 focus-within:ring-focus">
        <textarea
          bind:this={input}
          bind:value={draft}
          onkeydown={onKeydown}
          rows="2"
          placeholder={problem ? 'Reply…' : 'Describe the problem…'}
          class="block max-h-40 min-h-[2.5rem] w-full resize-none bg-transparent px-1.5 py-1 text-sm text-fg outline-none placeholder:text-faint"
        ></textarea>
        <div class="mt-1 flex items-center gap-1">
          {#if dictation === 'recording'}
            <!-- While dictating, the row shows the recording instead of the chips. -->
            <span class="flex min-w-0 flex-1 items-center gap-2 px-1.5 text-xs tabular-nums text-muted" data-testid="ai-dictation-recording">
              <span class="h-2 w-2 shrink-0 animate-pulse rounded-full bg-status-crit" aria-hidden="true"></span>
              <span class="flex h-4 items-center gap-[2px]" aria-hidden="true">
                {#each [0.5, 0.8, 1, 0.7, 0.9, 0.6, 0.85] as k, i (i)}
                  <span class="w-[3px] rounded-full bg-fg transition-[height] duration-75" style="height: {Math.max(3, Math.round(16 * Math.min(1, level * k * 2.5)))}px"></span>
                {/each}
              </span>
              <span class="truncate">Listening · {formatElapsed(elapsed)}</span>
            </span>
            <button type="button" class={iconBtn} title="Discard (Esc)" aria-label="Discard the recording" onclick={cancelDictation}><Icon name="close" size={13} /></button>
            <button
              type="button"
              class={sendBtn}
              title="Stop and insert the text (Ctrl+Shift+Space)"
              aria-label="Stop dictating and insert the text"
              onclick={() => void finishDictation()}><Icon name="check" size={13} /></button
            >
          {:else}
            {#if dictation === 'transcribing'}
              <span class="flex min-w-0 flex-1 items-center gap-2 px-1.5 text-xs text-muted" role="status" data-testid="ai-dictation-busy">
                <span class="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"></span>
                <span class="truncate">{modelLoad && settings?.dictation?.engine !== 'openai' ? `Downloading the speech model (first time only)… ${Math.round(modelLoad.progress)}%` : 'Transcribing…'}</span>
              </span>
            {:else}
              {#if settings}
                {#key modelChipKey}
                <Select
                  value={settings.provider}
                  options={models}
                  onValueChange={(v) => void changeProvider(v)}
                  class={chip}
                  contentClass="w-64"
                  aria-label="AI model"
                  title="Who answers from the next message on"
                >
                  {#snippet leading()}<span class="text-accent"><Icon name="sparkle" size={12} /></span>{/snippet}
                </Select>
                {/key}
              {/if}
              <Select
                value={autoApprove}
                options={AUTO_APPROVE_CHIP_OPTIONS}
                onValueChange={(v) => void changeAutoApprove(v)}
                class="{chip} {autoApprove === 'off' ? '' : '!text-fg'}"
                contentClass="w-64"
                aria-label="Run commands without asking"
                title={AUTO_APPROVE_HINT[autoApprove]}
              >
                {#snippet leading()}<span class={autoApprove === 'off' ? 'text-faint' : 'text-status-ok'}><Icon name="shield" size={12} /></span>{/snippet}
              </Select>
              <span class="flex-1"></span>
              <button
                type="button"
                class={iconBtn}
                title="Dictate (Ctrl+Shift+Space)"
                aria-label="Dictate a message"
                data-testid="ai-dictate"
                onclick={() => void startDictation()}><Icon name="mic" size={14} /></button
              >
            {/if}
            {#if running}
              <button type="button" class={sendBtn} title="Stop" aria-label="Stop the answer" onclick={() => void stop()}><Icon name="stop" size={13} /></button>
            {:else}
              <button
                type="button"
                class="{sendBtn} disabled:opacity-40"
                title="Send (Enter)"
                aria-label="Send"
                disabled={!draft.trim() || sending}
                onclick={() => void send()}><Icon name="send" size={13} /></button
              >
            {/if}
          {/if}
        </div>
      </div>
    </div>
  {/if}
</aside>
