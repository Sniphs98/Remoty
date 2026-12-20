<script lang="ts">
  // A live terminal tab (tech-gui.md §3.1). One instance per terminal session, kept
  // mounted for the session's whole life — hidden, not destroyed, when another entity
  // is active — so scrollback and the byte stream survive tab switches. Raw output
  // arrives on a per-session channel (§3.3/§3.6); keystrokes/resizes go back over the
  // terminal commands. Subscribes to the theme store and re-themes live (§5.1).
  import '@xterm/xterm/css/xterm.css';
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { createTerminal, type EngineHandle, type EngineTerminal } from './terminalEngine';
  import { theme } from '$lib/stores/theme';
  import { xtermTheme } from '$lib/theme/terminalTheme';
  import { sessions, type Session } from '$lib/stores/sessions';
  import { hosts } from '$lib/stores/hosts';
  import { isOnePasswordReference } from './onePasswordRef';
  import { closeSession, spawnSession } from '$lib/stores/navigation';
  import { events, type SshConnectStageDto } from '$lib/bindings';
  import { streamerMode, displayHostname } from '$lib/stores/streamer';
  import { Icon } from '$lib/theme';
  import { displayReference } from './onePasswordRef';
  import { advance, sshConnectSteps, stageOfError, stepStatus, suggestedCommand } from './sshConnectSteps';
  import { terminalDidExit } from '$lib/ipc/router';
  import { lastError } from '$lib/stores/notifications';
  import { terminalOpen, terminalOpenLocal, terminalWrite, terminalResize, terminalClose, terminalSecurity } from '$lib/ipc/commands';
  import { kexBadge, type KexBadge } from './kexBadge';
  import { shouldFadeTop } from './terminalFade';
  import { chunkBytes, typedCommandLine } from './terminalInput';
  import { shellQuote } from './shellQuote';
  import { copySelection, isCopyChord, isMacPlatform, isPasteChord, pasteFromClipboard } from './terminalClipboard';
  import { terminalBlocks, terminalCopyOnSelect, terminalEngine, terminalGpu, terminalRightClick } from '$lib/stores/terminalPrefs';
  import ContextMenu, { type ContextMenuItem } from '$lib/components/ContextMenu.svelte';
  import { Channel, type TerminalBytes, type AiShellContextDto } from '$lib/bindings';
  import { metrics } from '$lib/stores/metrics';
  import { services } from '$lib/stores/services';
  import AiPanel from './AiPanel.svelte';
  import { runAndCapture, type CaptureResult } from './aiCapture';
  import { BlockTracker, type CommandBlock } from './terminalBlocks';
  import TerminalBlocks from './TerminalBlocks.svelte';

  let { session, active }: { session: Session; active: boolean } = $props();

  const btn =
    'inline-flex items-center gap-1.5 rounded-full border border-default px-2.5 py-1 text-xs font-medium text-muted ' +
    'transition hover:border-strong hover:bg-accent hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

  // Connecting an SSH tab, step by step (the main process reports each as it's reached),
  // and where it stopped if it failed — shown over the terminal until the shell is open.
  // Shown only once connecting takes a moment, so a quick connection doesn't flash it.
  let connectPhase = $state<'connecting' | 'failed' | 'open'>('connecting');
  let connectStage = $state<SshConnectStageDto | null>(null);
  let connectError = $state('');
  let showConnecting = $state(false);
  let copied = $state(false);
  // A tab keeps its session for its whole life.
  // svelte-ignore state_referenced_locally
  const progressKey = `terminal-${session.id}`;
  const connectHost = $derived(session.localProfileId ? undefined : $hosts.find((h) => h.name === session.hostName));
  const connectSteps = $derived(
    connectHost
      ? sshConnectSteps(
          connectHost,
          `${displayHostname(connectHost.hostname, $streamerMode)}:${connectHost.portRef ? '…' : connectHost.port}`,
          displayReference(connectHost.user)
        )
      : []
  );
  const keygen = $derived(suggestedCommand(connectError));

  function tryAgain(): void {
    closeSession(session.id);
    spawnSession('terminal', session.hostName);
  }

  // Sign-in failed and 1Password couldn't give the password: type one, for this tab only.
  const askPassword = $derived(connectPhase === 'failed' && /authentication failed/i.test(connectError) && /1Password/.test(connectError));
  let oncePassword = $state('');
  function signInOnce(e: SubmitEvent): void {
    e.preventDefault();
    if (!oncePassword) return;
    closeSession(session.id);
    spawnSession('terminal', session.hostName, { oneTimePassword: oncePassword });
  }

  async function copyCommand(): Promise<void> {
    if (!keygen) return;
    await navigator.clipboard.writeText(keygen);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  // The Nerd Font families come after the generic `monospace`, not merely after the
  // named system ones: the named list is macOS/Windows-only, so on a Linux desktop a
  // patched font ahead of the generic would become the terminal's Latin face and size
  // its cell from itself. Per-character fallback continues past a generic family, so the
  // Private Use Area glyphs (starship, powerlevel10k, eza --icons) still reach the tail.
  // Within the tail, the single-width variants come first — Nerd Fonts v3 ships icons at
  // double width in the bare family and one cell wide in its `Mono` twin.
  const MONO =
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace, ' +
    '"Symbols Nerd Font Mono", "Symbols Nerd Font", "MesloLGS NF", ' +
    '"JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", ' +
    '"Hack Nerd Font Mono", "Hack Nerd Font", ' +
    '"FiraCode Nerd Font Mono", "FiraCode Nerd Font"';
  // One encoder for the keystroke hot path instead of one per input event.
  const ENCODER = new TextEncoder();

  // A large paste arrives as one onData; sending it as a single number[] would freeze
  // the UI thread (§9). Split into bounded chunks and await each so paint yields between
  // them; a serialization chain keeps all input strictly in order across events.
  // Copy/paste: the chord depends on the platform, and copy has to read xterm's own
  // selection (see terminalClipboard.ts). Returning false from the custom handler keeps
  // the keystroke away from the shell; anything we don't claim falls through untouched,
  // so Ctrl+C still interrupts and Ctrl+V still reaches readline.
  const mac = isMacPlatform();
  function handleClipboardKey(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown' || term === undefined) return true;
    if (isAiChord(event)) {
      toggleAi();
      return false;
    }
    if (isCopyChord(event, mac)) {
      if (!term.hasSelection()) return true;
      void copySelection(term).catch(() => {});
      return false;
    }
    if (isPasteChord(event, mac)) {
      event.preventDefault();
      void pasteFromClipboard(term).catch((err) => lastError.set(err instanceof Error ? err.message : String(err)));
      return false;
    }
    return true;
  }

  // Marking text copies it straight away, the way PuTTY and most X11 terminals behave
  // — off via Settings for anyone who'd rather keep their clipboard.
  function handleSelectionChange(): void {
    if (!$terminalCopyOnSelect || term === undefined || !term.hasSelection()) return;
    void copySelection(term).catch(() => {});
  }

  // Right-click pastes outright (PuTTY), copies-or-pastes (Windows Terminal) or opens a
  // small menu — a setting, since which one feels right is a matter of which terminal
  // you grew up with.
  let terminalMenu = $state<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  function pasteIntoTerm(): void {
    if (term === undefined) return;
    void pasteFromClipboard(term).catch((err) =>
      lastError.set(err instanceof Error ? err.message : String(err))
    );
  }

  function handleContextMenu(event: MouseEvent): void {
    if (term === undefined) return;
    event.preventDefault();
    if ($terminalRightClick === 'copyPaste' && term.hasSelection()) {
      const t = term;
      void copySelection(t)
        .catch(() => {})
        .finally(() => t.clearSelection());
      return;
    }
    if ($terminalRightClick === 'paste' || $terminalRightClick === 'copyPaste') {
      pasteIntoTerm();
      return;
    }
    const hasSelection = term.hasSelection();
    terminalMenu = {
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          label: 'Copy',
          icon: 'file',
          disabled: !hasSelection,
          onSelect: () => {
            if (term) void copySelection(term).catch(() => {});
          }
        },
        { label: 'Paste', icon: 'upload', onSelect: pasteIntoTerm }
      ]
    };
  }

  // The AI helper beside the terminal (AiPanel). Its problems belong to the host — or, for
  // a local tab, to the shell profile — so they come back in the next tab to the same place.
  let aiOpen = $state(false);
  const aiHostKey = $derived(session.localProfileId ? `local:${session.localProfileId}` : session.hostName);
  // This terminal session, told apart from earlier ones (the AI gets a note when a
  // problem continues in a new session).
  // svelte-ignore state_referenced_locally
  const aiSessionKey = `${Date.now()}-${session.id}`;

  function isAiChord(event: KeyboardEvent): boolean {
    return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'a';
  }

  function toggleAi(): void {
    aiOpen = !aiOpen;
    if (!aiOpen) requestAnimationFrame(() => term?.focus());
  }

  // The panel's width: dragged at its left edge, kept per machine in localStorage so
  // every tab (and the next start) opens it as wide as last time. Null = the default
  // (26rem, at most 45% of the tab). The terminal keeps at least MIN_TERMINAL_WIDTH.
  const AI_WIDTH_KEY = 'remoty-ai-panel-width';
  const MIN_AI_WIDTH = 280;
  const MIN_TERMINAL_WIDTH = 240;
  function storedAiWidth(): number | null {
    try {
      const value = Number(localStorage.getItem(AI_WIDTH_KEY));
      return Number.isFinite(value) && value >= MIN_AI_WIDTH ? value : null;
    } catch {
      return null;
    }
  }
  let aiWidth = $state<number | null>(storedAiWidth());
  let aiPanelEl = $state<HTMLDivElement | undefined>();

  function clampAiWidth(width: number): number {
    const row = aiPanelEl?.parentElement?.clientWidth ?? window.innerWidth;
    return Math.round(Math.max(MIN_AI_WIDTH, Math.min(width, row - MIN_TERMINAL_WIDTH)));
  }

  function saveAiWidth(): void {
    try {
      if (aiWidth == null) localStorage.removeItem(AI_WIDTH_KEY);
      else localStorage.setItem(AI_WIDTH_KEY, String(aiWidth));
    } catch {
      // localStorage unavailable: the width just lasts for this tab.
    }
  }

  function startAiResize(event: PointerEvent): void {
    if (event.button !== 0 || !aiPanelEl) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = aiPanelEl.getBoundingClientRect().width;
    const move = (e: PointerEvent): void => {
      aiWidth = clampAiWidth(startWidth + (startX - e.clientX)); // dragging left widens it
    };
    const stop = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      saveAiWidth();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  function aiResizeKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const current = aiPanelEl?.getBoundingClientRect().width ?? MIN_AI_WIDTH;
    aiWidth = clampAiWidth(current + (event.key === 'ArrowLeft' ? 24 : -24));
    saveAiWidth();
  }

  function resetAiWidth(): void {
    aiWidth = null;
    saveAiWidth();
  }

  function localShellKind(profileId: string): string {
    if (profileId === 'pwsh' || profileId === 'powershell') return 'powershell';
    if (profileId === 'cmd') return 'cmd';
    if (profileId === 'git-bash') return 'bash';
    if (profileId.startsWith('wsl:')) return 'wsl';
    return 'shell';
  }

  function aiShell(): AiShellContextDto {
    if (session.localProfileId) return { kind: localShellKind(session.localProfileId), hostLabel: session.hostName };
    const os = get(metrics).get(session.hostName)?.osInfo ?? undefined;
    const found = get(services).get(session.hostName);
    return {
      kind: 'ssh',
      hostLabel: session.hostName,
      ...(os ? { os } : {}),
      ...(found?.kind === 'detected' && found.services.length ? { services: found.services.map((x) => x.kind) } : {})
    };
  }

  /** Types an AI-proposed command into this shell and captures its output. Focus moves
   *  to the terminal, so a sudo password prompt can be answered right away. */
  function aiRun(command: string, signal: AbortSignal): Promise<CaptureResult> {
    if (!term || termId == null) return Promise.reject(new Error('The terminal is not connected.'));
    const t = term;
    const done = runAndCapture(t, command, { send: (line) => sendInput(ENCODER.encode(typedCommandLine(line))), signal });
    t.focus();
    return done;
  }

  // Command blocks (terminalBlocks.ts): each command and its output, with actions on hover.
  let blocks = $state.raw<{ tracker: BlockTracker; term: EngineTerminal; host: HTMLElement } | undefined>();
  let aiSeed = $state<{ text: string } | null>(null);

  function rerunBlock(command: string): void {
    if (termId == null) return;
    sendInput(ENCODER.encode(typedCommandLine(command)));
    term?.focus();
  }

  /** Opens the AI helper with the command and its output in the message box. */
  function askAiAboutBlock(block: CommandBlock, output: string): void {
    const MAX = 4000;
    const clipped = output.length > MAX ? `…${output.slice(-MAX)}` : output;
    const status = block.exitCode === undefined ? '' : block.exitCode === 0 ? ' (it succeeded)' : ` (it exited with status ${block.exitCode})`;
    const fence = '```';
    aiSeed = {
      text: `I ran \`${block.command}\`${status}. What does this tell me?\n\n${fence}\n${clipped || '(no output)'}\n${fence}`
    };
    aiOpen = true;
  }

  /** Puts a command on the prompt without running it, to edit first. */
  function aiInsert(command: string): void {
    if (!term) return;
    term.paste(command.replace(/\r\n?/g, '\n').replace(/\n+$/, ''));
    term.focus();
  }

  let writeChain: Promise<void> = Promise.resolve();
  function sendInput(bytes: Uint8Array): void {
    if (termId == null || bytes.length === 0) return;
    writeChain = writeChain.then(async () => {
      for (const chunk of chunkBytes(bytes)) {
        if (destroyed || termId == null) return;
        try {
          await terminalWrite(termId, chunk);
        } catch {
          // Stop this input on a write failure rather than sending a gapped stream.
          return;
        }
      }
    });
  }

  let container: HTMLDivElement;
  let term: EngineTerminal | undefined;
  let engine: EngineHandle | undefined;
  let termId: number | undefined;
  let destroyed = false;
  let connected = false;
  let ready = $state(false);
  // An SSH tab's key exchange: post-quantum (ML-KEM-768 + X25519) or classical.
  let kex = $state<KexBadge | null>(null);
  let themeUnsub: (() => void) | undefined;
  let gpuUnsub: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let fitScheduled = false;
  // The top-edge fade dissolves scrolled output into the top edge, but never the live
  // prompt: after `clear`/Ctrl+L the cursor homes to the top, so the fade must lift
  // there (see terminalFade). Recomputed after every write too, since those resets
  // move the viewport without firing onScroll.
  let scrolled = $state(false);
  function syncScrolled(): void {
    const buf = term?.buffer.active;
    scrolled = !!buf && shouldFadeTop(buf.viewportY, buf.baseY, buf.cursorY);
  }

  /** Fit the terminal to its container and tell the backend, but only while visible —
   *  a hidden (display:none) container measures 0, so it refits when shown instead. */
  function safeFit(): void {
    if (!term || !engine || !active) return;
    try {
      engine.fit();
    } catch {
      return;
    }
    if (termId != null) void terminalResize(termId, term.cols, term.rows).catch(() => {});
  }

  function scheduleFit(): void {
    if (fitScheduled) return;
    fitScheduled = true;
    requestAnimationFrame(() => {
      fitScheduled = false;
      safeFit();
    });
  }

  onMount(() => {
    let stopProgress: (() => void) | undefined;
    const showTimer = setTimeout(() => (showConnecting = true), 400);
    if (!session.localProfileId) {
      events.sshConnectProgress
        .listen((e) => {
          if (e.payload.key === progressKey) connectStage = advance(connectSteps, connectStage, e.payload.stage);
        })
        .then((off) => (destroyed ? off() : (stopProgress = off)))
        .catch(() => {
          // No Electron bridge (tests): the steps just don't advance on their own.
        });
    }
    void (async () => {
      // The engine is picked once per tab (Settings → Terminal); the tab keeps it.
      const handle = await createTerminal(get(terminalEngine), {
        fontFamily: MONO,
        fontSize: 13,
        cursorBlink: true,
        scrollback: 5000,
        theme: xtermTheme(get(theme))
      });
      if (destroyed) {
        handle.term.dispose();
        return;
      }
      engine = handle;
      term = handle.term;
      term.open(container);
      gpuUnsub = handle.followGpu(terminalGpu);
      term.onScroll(syncScrolled);
      // Before any output is written, so the shell's first marks are seen.
      const tracker = new BlockTracker(term);
      handle.onShellMark((payload) => tracker.mark(payload));
      blocks = { tracker, term, host: container };

      // The #1 theme-regression guard (§5.1): push the matching theme to this
      // terminal — including already-open ones — whenever the store flips.
      themeUnsub = theme.subscribe((t) => {
        if (term) handle.setTheme(xtermTheme(t));
      });

      // Route raw output into xterm. The channel is typed `number[]`, but the raw path
      // actually delivers an `ArrayBuffer` (§3.3); `Uint8Array` wraps either.
      const channel = new Channel<TerminalBytes>();
      channel.onmessage = (msg) => {
        if (!term) return;
        if (!connected) {
          connected = true;
          sessions.setStatus(session.id, 'connected');
        }
        term.write(new Uint8Array(msg as unknown as ArrayBuffer), syncScrolled);
      };

      // Fit before opening so the remote PTY starts at the visible size.
      safeFit();
      // A local tab is a shell on this machine (its profile), not a host.
      const id = session.localProfileId
        ? await terminalOpenLocal(session.localProfileId, term.cols || 80, term.rows || 24, channel)
        : await terminalOpen(session.hostName, term.cols || 80, term.rows || 24, channel, progressKey, session.oneTimePassword);
      connectPhase = 'open';
      clearTimeout(showTimer);
      stopProgress?.();
      if (destroyed) {
        void terminalClose(id).catch(() => {});
        return;
      }
      termId = id;
      sessions.setTermId(session.id, id);
      if (!session.localProfileId) {
        void terminalSecurity(id)
          .then((security) => (kex = security ? kexBadge(security) : null))
          .catch(() => {});
      }
      // The remote may have already exited before this id was recorded (fast-fail
      // connect race): terminal-exited couldn't match the tab, so close it now.
      if (terminalDidExit(id)) {
        closeSession(session.id);
        return;
      }

      // The host's configured default path (tech-gui.md §4.1 — SFTP already opens
      // there; a fresh terminal cd's into it too), same technique as
      // SftpTerminalDrawer.svelte: queued by the pty until the shell is ready to read
      // it, no race with the shell's own startup.
      const host = session.localProfileId ? undefined : get(hosts).find((h) => h.name === session.hostName);
      // A 1Password reference can't be typed as a path; the backend read it and
      // started the shell there already.
      if (host?.defaultPath && !isOnePasswordReference(host.defaultPath)) sendInput(ENCODER.encode(`cd ${shellQuote(host.defaultPath)}\n`));
      // The host's startup command, typed in after that `cd` — visible in the terminal and
      // its history, exactly as if the user had entered it.
      if (host?.startupCommand) sendInput(ENCODER.encode(typedCommandLine(host.startupCommand)));

      // Text keystrokes/paste are UTF-8; onBinary carries raw 8-bit sequences
      // (e.g. legacy mouse reporting) that must go byte-for-byte, not re-encoded.
      term.attachCustomKeyEventHandler(handleClipboardKey);
      term.onSelectionChange(handleSelectionChange);
      term.onData((data) => {
        blocks?.tracker.input(data);
        sendInput(ENCODER.encode(data));
      });
      term.onBinary((data) => sendInput(Uint8Array.from(data, (ch) => ch.charCodeAt(0) & 0xff)));

      resizeObserver = new ResizeObserver(() => scheduleFit());
      resizeObserver.observe(container);

      ready = true;
      if (active) term.focus();
    })().catch((err) => {
      // `terminal_open` itself failed (e.g. the session could not be spawned): no
      // PtyExited follows, so mark the tab failed here instead of leaving it hung. An SSH
      // tab says where and why on its own screen; a local one in the status bar.
      const message = err instanceof Error ? err.message : String(err);
      if (session.localProfileId) lastError.set(message);
      connectError = message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      // The error says where it stopped, also when no step was reported (the tab joined a
      // connection the dashboard was already making).
      const failedAt = stageOfError(connectError);
      if (failedAt) connectStage = advance(connectSteps, connectStage, failedAt);
      connectPhase = 'failed';
      showConnecting = true;
      clearTimeout(showTimer);
      stopProgress?.();
      sessions.setStatus(session.id, 'failed');
    });
    return () => {
      clearTimeout(showTimer);
      stopProgress?.();
    };
  });

  onDestroy(() => {
    destroyed = true;
    themeUnsub?.();
    gpuUnsub?.();
    resizeObserver?.disconnect();
    blocks?.tracker.dispose();
    // Idempotent: a remote-exit teardown already dropped this id backend-side (§3.4).
    if (termId != null) void terminalClose(termId).catch(() => {});
    term?.dispose();
    // Null it so a byte still in flight (destroyed-before-open race) can't write to
    // a disposed terminal — the channel callback's `if (!term)` guard then bails.
    term = undefined;
    engine = undefined;
  });

  // Becoming visible: a hidden container measured 0, so refit and take focus.
  $effect(() => {
    if (active && ready) {
      requestAnimationFrame(() => {
        safeFit();
        term?.focus();
        syncScrolled();
      });
    }
  });
</script>

<!-- bg-surface fills behind the macOS traffic lights (no seam). Text selection stays
     disabled app-wide (app.css); the terminal is the one selectable surface, handled
     by xterm's own selection (not CSS). -->
<div class="absolute inset-0 flex overflow-hidden bg-surface {active ? '' : 'hidden'}">
  <div class="relative h-full min-w-0 flex-1">
  <!-- Inset via this wrapper, not the xterm host: padding on the element xterm mounts
       into makes FitAddon over-size, sliding the last row under the status bar. The top
       inset clears the macOS traffic-light strip; the bottom gap clears the footer. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -- the terminal's own keyboard
       handling lives in xterm; this only replaces the browser's context menu. -->
  <div
    class="h-full w-full"
    style="padding: {$terminalBlocks ? '0.75rem 0.75rem 1rem 1.25rem' : '0.75rem 0.5rem 1rem'};"
    oncontextmenu={handleContextMenu}
  >
    <div bind:this={container} class="terminal-host h-full w-full" class:term-fade={scrolled}></div>
    {#if ready && blocks && $terminalBlocks}
      <TerminalBlocks
        term={blocks.term}
        tracker={blocks.tracker}
        host={blocks.host}
        rightInset={kex ? 88 : 44}
        onRerun={rerunBlock}
        onAskAi={askAiAboutBlock}
      />
    {/if}
  </div>

  {#if ready && kex}
    <span
      class="absolute z-10 grid h-8 w-8 place-items-center rounded-full border border-default bg-surface-raised shadow-soft {kex.tone === 'ok' ? 'text-status-ok' : 'text-status-warn'} {aiOpen ? 'right-4' : 'right-14'}"
      style="top: 0.75rem;"
      role="img"
      title={kex.title}
      aria-label={kex.label}
      data-kex={kex.tone}
    >
      <Icon name="shield" size={15} />
    </span>
  {/if}

  {#if ready && !aiOpen}
    <button
      type="button"
      class="ai-open absolute right-4 z-10 grid h-8 w-8 place-items-center rounded-full border border-default bg-surface-raised text-muted shadow-soft transition hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      style="top: 0.75rem;"
      title="AI helper (Ctrl+Shift+A)"
      aria-label="Open the AI helper"
      onclick={toggleAi}
    >
      <Icon name="sparkle" size={15} />
    </button>
  {/if}

  {#if !session.localProfileId && connectPhase !== 'open' && showConnecting}
    <div class="absolute inset-0 z-20 grid place-items-center bg-surface p-6">
      <div class="w-full max-w-md space-y-3 text-center">
        <p class="font-medium">
          {connectPhase === 'failed' ? `Could not connect to ${session.hostName}` : `Connecting to ${session.hostName}`}
        </p>
        {#if connectPhase === 'connecting'}
          <div class="connect-bar mx-auto h-1 w-56 overflow-hidden rounded-full bg-surface-inset" aria-hidden="true"></div>
        {/if}
        <ol class="mx-auto w-72 space-y-2 pt-2 text-left text-sm" aria-label="Connection steps">
          {#each connectSteps as step, i (step.stage)}
            {@const status = stepStatus(connectSteps, connectStage, i, connectPhase === 'failed')}
            <li class="flex items-center gap-2.5 {status === 'pending' ? 'text-faint' : status === 'done' ? 'text-muted' : 'text-fg'}" data-status={status}>
              <span class="grid h-4 w-4 shrink-0 place-items-center">
                {#if status === 'done'}
                  <span class="step-in text-status-ok"><Icon name="check" size={14} /></span>
                {:else if status === 'active'}
                  <span class="spinner h-3.5 w-3.5 rounded-full border-2 border-[var(--border)] border-t-[var(--accent)]"></span>
                {:else if status === 'failed'}
                  <span class="step-in text-status-crit"><Icon name="close" size={14} /></span>
                {:else}
                  <span class="h-1.5 w-1.5 rounded-full bg-[var(--border)]"></span>
                {/if}
              </span>
              <span class="min-w-0 flex-1 truncate">{step.label}</span>
            </li>
          {/each}
        </ol>
        {#if connectPhase === 'failed'}
          <p class="rounded-lg bg-surface-inset px-3 py-2 text-left text-sm text-muted" role="alert">{connectError}</p>
          {#if askPassword}
            <form class="mx-auto w-72 space-y-2 pt-1 text-left" onsubmit={signInOnce}>
              <label class="block space-y-1 text-xs font-medium text-muted">
                <span>Password for {connectHost ? displayReference(connectHost.user) : 'this host'}</span>
                <input
                  bind:value={oncePassword}
                  type="password"
                  autocomplete="off"
                  class="w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
                />
              </label>
              <p class="text-xs text-faint">Used for this connection only, not saved.</p>
              <button type="submit" class={btn} disabled={!oncePassword}>Sign in with this password</button>
            </form>
          {/if}
          <div class="flex flex-wrap justify-center gap-2 pt-1">
            {#if keygen}
              <button type="button" class={btn} onclick={() => void copyCommand()} title={keygen}>
                {copied ? 'Copied' : 'Copy the ssh-keygen command'}
              </button>
            {/if}
            <button type="button" class={btn} onclick={tryAgain}>
              <Icon name="refresh" size={12} />
              Try again
            </button>
            <button type="button" class={btn} onclick={() => closeSession(session.id)}>Close tab</button>
          </div>
        {/if}
      </div>
    </div>
  {/if}
  </div>

  {#if aiOpen}
    <!-- svelte-ignore a11y_no_static_element_interactions -- only catches the panel's toggle chord. -->
    <div
      bind:this={aiPanelEl}
      class="relative h-full shrink-0 border-l border-default {aiWidth == null ? 'w-[min(26rem,45%)]' : ''}"
      style={aiWidth == null ? undefined : `width: min(${aiWidth}px, calc(100% - ${MIN_TERMINAL_WIDTH}px))`}
      onkeydown={(e) => {
        if (isAiChord(e)) {
          e.preventDefault();
          toggleAi();
        }
      }}
    >
      <!-- The drag handle straddles the border; double-click goes back to the default width. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -- a focusable separator is the ARIA splitter pattern. -->
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize AI helper"
        tabindex="0"
        title="Drag to resize, double-click to reset"
        class="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:content-[''] hover:after:bg-accent focus-visible:outline-none focus-visible:after:bg-accent"
        data-testid="ai-panel-resize"
        onpointerdown={startAiResize}
        ondblclick={resetAiWidth}
        onkeydown={aiResizeKey}
      ></div>
      <AiPanel
        hostKey={aiHostKey}
        hostLabel={session.hostName}
        sessionKey={aiSessionKey}
        shell={aiShell}
        runCommand={aiRun}
        insertCommand={aiInsert}
        onClose={toggleAi}
        seed={aiSeed}
      />
    </div>
  {/if}
</div>
{#if terminalMenu}
  <ContextMenu
    x={terminalMenu.x}
    y={terminalMenu.y}
    items={terminalMenu.items}
    onClose={() => {
      terminalMenu = null;
      // Back to the terminal, so typing (or Enter after a paste) goes to the shell.
      term?.focus();
    }}
  />
{/if}

<style>
  .spinner {
    animation: spin 0.8s linear infinite;
  }
  .step-in {
    animation: pop 0.25s ease-out;
  }
  .connect-bar {
    position: relative;
  }
  .connect-bar::after {
    content: '';
    position: absolute;
    inset: 0;
    width: 40%;
    border-radius: 9999px;
    background: var(--accent);
    animation: sweep 1.4s ease-in-out infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  @keyframes sweep {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(250%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner,
    .step-in,
    .connect-bar::after {
      animation: none;
    }
  }
  /* Scrolled output dissolves into the top edge instead of hard-clipping (on only while
     scrolled, so the first line stays crisp). black/transparent are mask alphas. */
  .ai-open {
    opacity: 0.55;
  }
  .ai-open:hover,
  .ai-open:focus-visible {
    opacity: 1;
  }
  .term-fade {
    -webkit-mask-image: linear-gradient(to bottom, transparent, black 2.25rem);
    mask-image: linear-gradient(to bottom, transparent, black 2.25rem);
  }
</style>
