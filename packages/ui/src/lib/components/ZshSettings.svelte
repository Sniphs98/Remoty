<script lang="ts">
  import { onMount } from 'svelte';
  import { Icon } from '$lib/theme';
  import type { ZshProfileInputDto } from '$lib/bindings';
  import { zshProfileLoad, zshProfileOpenFolder, zshProfileSave, zshPromptAdd, zshPromptRemove } from '$lib/ipc/commands';

  let loaded = $state(false);
  let zshrc = $state('');
  let plugins = $state('');
  let theme = $state('');
  let prompt = $state('standard');
  let customPrompts = $state<string[]>([]);
  let folder = $state('');
  let homeFiles = $state<string[]>([]);
  let defaults = $state<ZshProfileInputDto | null>(null);
  let saving = $state(false);
  let status = $state<{ kind: 'idle' } | { kind: 'ok'; text: string } | { kind: 'error'; text: string }>({ kind: 'idle' });

  const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  async function load(): Promise<void> {
    try {
      const p = await zshProfileLoad();
      zshrc = p.zshrc;
      plugins = p.plugins;
      theme = p.theme;
      prompt = p.prompt;
      customPrompts = p.customPrompts;
      folder = p.folder;
      homeFiles = p.homeFiles;
      defaults = p.defaults;
    } catch {
      status = { kind: 'idle' };
    }
    loaded = true;
  }

  onMount(load);

  async function save(): Promise<void> {
    saving = true;
    status = { kind: 'idle' };
    try {
      await zshProfileSave({ zshrc, plugins, theme, prompt });
      status = { kind: 'ok', text: 'Saved. The next install on a server uses it.' };
    } catch (e) {
      status = { kind: 'error', text: message(e) };
    } finally {
      saving = false;
    }
  }

  function restoreDefaults(): void {
    if (!defaults) return;
    zshrc = defaults.zshrc;
    plugins = defaults.plugins;
    theme = defaults.theme;
    prompt = defaults.prompt;
    status = { kind: 'idle' };
  }

  // Added presets are kept right away; the choice of style is saved with Save.
  async function addPrompt(): Promise<void> {
    try {
      const name = await zshPromptAdd();
      if (name === null) return;
      customPrompts = [...new Set([...customPrompts, name])].sort();
      prompt = `custom:${name}`;
      status = { kind: 'ok', text: `Added "${name}". Save to use it for the next install.` };
    } catch (e) {
      status = { kind: 'error', text: message(e) };
    }
  }

  async function removePrompt(name: string): Promise<void> {
    try {
      await zshPromptRemove(name);
      customPrompts = customPrompts.filter((n) => n !== name);
      if (prompt === `custom:${name}`) prompt = 'standard';
    } catch (e) {
      status = { kind: 'error', text: message(e) };
    }
  }

  const presetActive = $derived(prompt !== 'none');

  async function openFolder(): Promise<void> {
    try {
      await zshProfileOpenFolder();
      await load();
    } catch (e) {
      status = { kind: 'error', text: message(e) };
    }
  }

  const field =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-focus';
  const pill =
    'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-strong px-4 py-1.5 text-sm text-fg transition hover:bg-accent hover:text-accent-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div>
  <p class="mb-5 text-xs text-muted">
    What the <span class="text-fg">Install zsh</span> button on a host's card puts on the server. Plugins and zsh itself
    are downloaded on this computer and copied over, so the server needs no internet. Each download is kept, so later
    installs work without internet here too.
  </p>

  <div class="space-y-4">
    <fieldset class="space-y-1.5 text-xs text-muted" aria-describedby="zsh-prompt-hint">
      <legend class="mb-1 font-medium">Prompt style</legend>
      <label class="flex items-center gap-2 text-sm text-fg">
        <input type="radio" name="zsh-prompt" value="standard" bind:group={prompt} class="accent-accent" />
        Remoty standard <span class="text-xs text-faint">powerlevel10k, the same on every server</span>
      </label>
      {#each customPrompts as name (name)}
        <div class="flex items-center gap-2">
          <label class="flex items-center gap-2 text-sm text-fg">
            <input type="radio" name="zsh-prompt" value={`custom:${name}`} bind:group={prompt} class="accent-accent" />
            <span class="font-mono">{name}</span>
          </label>
          <button
            type="button"
            class="text-xs text-muted underline decoration-dotted hover:text-fg"
            aria-label={`Remove the prompt style ${name}`}
            onclick={() => removePrompt(name)}
          >
            Remove
          </button>
        </div>
      {/each}
      <label class="flex items-center gap-2 text-sm text-fg">
        <input type="radio" name="zsh-prompt" value="none" bind:group={prompt} class="accent-accent" />
        None <span class="text-xs text-faint">the .zshrc and theme below as written</span>
      </label>
      <button
        type="button"
        class="text-xs text-muted underline decoration-dotted hover:text-fg disabled:opacity-50"
        disabled={!loaded}
        onclick={addPrompt}
      >
        Add your own .p10k.zsh…
      </button>
      <p id="zsh-prompt-hint" class="font-normal text-faint">
        A style is a powerlevel10k config: the server gets powerlevel10k and that config as
        <span class="font-mono">~/.p10k.zsh</span>, and p10k's setup wizard stays off. To make your own, run
        <span class="font-mono">p10k configure</span> on a server once and add the
        <span class="font-mono">~/.p10k.zsh</span> it writes.
      </p>
    </fieldset>
    <div class="space-y-1 text-xs font-medium text-muted">
      <label for="zsh-zshrc" class="block">.zshrc</label>
      <textarea
        id="zsh-zshrc"
        aria-describedby="zsh-zshrc-hint"
        bind:value={zshrc}
        rows="16"
        class="{field} font-mono text-xs leading-relaxed"
        spellcheck="false"
      ></textarea>
      <p id="zsh-zshrc-hint" class="font-normal text-faint">
        The plugins load where it says <span class="font-mono">source ~/.zsh/plugins.zsh</span>; without that line they
        load at the end.
      </p>
    </div>

    <div class="space-y-1 text-xs font-medium text-muted">
      <label for="zsh-plugins" class="block">Plugins</label>
      <textarea
        id="zsh-plugins"
        aria-describedby="zsh-plugins-hint"
        bind:value={plugins}
        rows="5"
        class="{field} font-mono text-xs leading-relaxed"
        spellcheck="false"
        placeholder="zsh-users/zsh-autosuggestions"
      ></textarea>
      <p id="zsh-plugins-hint" class="font-normal text-faint">
        One GitHub repository per line, as owner/repo or owner/repo@branch. They load in this order, so keep
        zsh-syntax-highlighting last.
      </p>
    </div>

    <div class="space-y-1 text-xs font-medium text-muted">
      <label for="zsh-theme" class="block">Theme (optional)</label>
      <input
        id="zsh-theme"
        aria-describedby="zsh-theme-hint"
        bind:value={theme}
        class="{field} font-mono disabled:opacity-50"
        placeholder="romkatv/powerlevel10k"
        spellcheck="false"
        disabled={presetActive}
      />
      <p id="zsh-theme-hint" class="font-normal text-faint">
        {#if presetActive}
          The prompt style brings powerlevel10k; pick None above to use a theme of your own.
        {:else}
          A GitHub repository too, loaded before the plugins.
        {/if}
      </p>
    </div>

    <div class="space-y-1 text-xs text-muted">
      <p class="font-medium">Extra files</p>
      <p class="text-faint">
        Everything in the <span class="font-mono">home</span> folder of the profile is copied into the home folder on
        the server, such as a <span class="font-mono">.p10k.zsh</span> for powerlevel10k.
      </p>
      {#if homeFiles.length}
        <p class="font-mono text-muted">{homeFiles.join(', ')}</p>
      {/if}
      {#if folder}
        <p class="break-all font-mono text-faint">{folder}</p>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2 pt-1">
      <button type="button" class={pill} disabled={!loaded || saving} onclick={save}>
        <Icon name="check" size={14} />
        Save
      </button>
      <button type="button" class={pill} disabled={!loaded} onclick={openFolder}>
        <Icon name="folder" size={14} />
        Open profile folder
      </button>
      <button
        type="button"
        class="text-xs text-muted underline decoration-dotted hover:text-fg disabled:opacity-50"
        disabled={!defaults}
        onclick={restoreDefaults}
      >
        Back to the defaults
      </button>
    </div>

    {#if status.kind === 'ok'}
      <p class="flex items-center gap-1.5 text-xs text-status-ok"><Icon name="check" size={12} />{status.text}</p>
    {:else if status.kind === 'error'}
      <p class="text-xs text-status-crit">{status.text}</p>
    {/if}
  </div>
</div>
