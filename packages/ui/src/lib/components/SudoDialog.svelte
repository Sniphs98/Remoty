<script lang="ts">
  // The app-wide "run this as root?" dialog (stores/sudo.ts). Mounted once in AppShell;
  // shows the first queued prompt, centered over everything, so a lack of rights is
  // hard to miss. Asks for the sudo password only when the backend has none to use
  // (none remembered for the host, no 1Password reference), runs the actions, and
  // stays open on a wrong password or a refusal so the user can try again. The typed
  // password lives in this component only while the dialog is open.
  import { tick } from 'svelte';
  import { Button, Icon } from '$lib/theme';
  import Modal from './Modal.svelte';
  import Switch from './Switch.svelte';
  import { sudoForget, sudoInfo } from '$lib/ipc/commands';
  import {
    finishSudo,
    runSudoActions,
    sudoRequests,
    type SudoActionState,
    type SudoRequest
  } from '$lib/stores/sudo';

  /** How many actions the list shows before "and N more". */
  const LIST_LIMIT = 6;

  let request = $derived<SudoRequest | undefined>($sudoRequests[0]);

  let shownId = $state<number | undefined>(undefined);
  let states = $state<SudoActionState[]>([]);
  let password = $state('');
  let remember = $state(false);
  let typing = $state(true);
  let source = $state<'remembered' | 'onePassword' | undefined>(undefined);
  let busy = $state(false);
  let error = $state<string | undefined>(undefined);
  let passwordInput = $state<HTMLInputElement | undefined>(undefined);

  // A new prompt came up: start it fresh, and learn what the backend can use.
  $effect(() => {
    const current = request;
    if (!current || current.id === shownId) return;
    shownId = current.id;
    states = current.actions.map(() => ({ status: 'waiting' }));
    password = '';
    remember = false;
    busy = false;
    error = undefined;
    typing = true;
    source = undefined;
    void sudoInfo(current.hostName)
      .then((info) => {
        if (shownId !== current.id) return;
        source = info.remembered ? 'remembered' : info.onePassword ? 'onePassword' : undefined;
        typing = source === undefined;
        if (typing) void focusPassword();
      })
      .catch(() => void focusPassword());
  });

  async function focusPassword(): Promise<void> {
    await tick();
    passwordInput?.focus();
  }

  function close(canceled: boolean): void {
    const current = request;
    if (!current || busy) return;
    password = '';
    finishSudo(current.id, { states, canceled });
  }

  async function forgetSaved(): Promise<void> {
    const current = request;
    if (!current) return;
    if (source === 'remembered') await sudoForget(current.hostName).catch(() => {});
    typing = true;
    source = undefined;
    void focusPassword();
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const current = request;
    if (!current || busy) return;
    busy = true;
    error = undefined;
    // Typed: what's in the field (empty tries without one, for a NOPASSWD rule).
    // Not typed: null, so the backend uses the remembered or 1Password one.
    const typed = typing ? password : null;
    const outcome = await runSudoActions(current.actions, states, typed === '' ? null : typed, typing && remember, (next) => {
      states = next;
    });
    states = outcome.states;
    busy = false;
    if (outcome.stop) {
      error = outcome.stop.message;
      if (outcome.stop.reason !== 'notAllowed') {
        password = '';
        typing = true;
        source = undefined;
        void focusPassword();
      }
      return;
    }
    if (states.every((s) => s.status === 'done')) {
      password = '';
      finishSudo(current.id, { states, canceled: false });
    } else {
      error = 'Some actions failed — see the list.';
    }
  }

  let failedOnly = $derived(states.length > 0 && states.every((s) => s.status !== 'waiting') && states.some((s) => s.status === 'failed'));
</script>

{#if request}
  {@const count = request.actions.length}
  <Modal label={request.title ?? 'Permission denied'} onClose={() => close(true)}>
    <form class="space-y-4 px-5 py-4" onsubmit={submit}>
      <div class="flex items-start gap-3 pr-6">
        <span class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--status-crit)_12%,transparent)] text-status-crit">
          <Icon name="shield" size={18} />
        </span>
        <div class="min-w-0 space-y-1">
          <h2 class="text-sm font-semibold">{request.title ?? 'Permission denied'}</h2>
          <p class="text-sm text-muted">
            {request.message ??
              `Your user on ${request.hostName} isn't allowed to do ${count === 1 ? 'this' : 'these'}. Run ${count === 1 ? 'it' : 'them'} as root with sudo?`}
          </p>
        </div>
      </div>

      <ul class="max-h-44 space-y-1 overflow-auto rounded-lg border border-default bg-surface-inset px-3 py-2 text-xs">
        {#each request.actions.slice(0, LIST_LIMIT) as item, i (i)}
          {@const state = states[i]}
          <li class="flex items-start gap-2">
            <span class="mt-0.5 w-3 shrink-0 {state?.status === 'done' ? 'text-status-ok' : state?.status === 'failed' ? 'text-status-crit' : 'text-faint'}">
              {#if state?.status === 'done'}<Icon name="check" size={12} />{:else if state?.status === 'failed'}<Icon name="close" size={12} />{:else}•{/if}
            </span>
            <span class="min-w-0">
              <span class="text-fg">{item.action}</span>
              {#if item.where}<span class="ml-1 font-mono text-faint">{item.where}</span>{/if}
              {#if state?.status === 'failed' && state.message}
                <span class="block text-status-crit">{state.message}</span>
              {/if}
            </span>
          </li>
        {/each}
        {#if count > LIST_LIMIT}
          <li class="pl-5 text-faint">and {count - LIST_LIMIT} more</li>
        {/if}
      </ul>

      {#if !failedOnly}
        {#if typing}
          <label class="block space-y-1.5 text-sm">
            <span class="text-muted">sudo password for {request.hostName}</span>
            <input
              bind:this={passwordInput}
              bind:value={password}
              type="password"
              autocomplete="off"
              spellcheck="false"
              disabled={busy}
              placeholder="Leave empty if sudo needs none"
              class="w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-focus"
            />
          </label>
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm text-muted">Remember for 15 minutes</span>
            <Switch bind:checked={remember} label="Remember the sudo password for 15 minutes" disabled={busy} />
          </div>
        {:else}
          <p class="text-sm text-muted">
            {source === 'remembered'
              ? `Using the sudo password you saved for ${request.hostName}.`
              : 'Reading the sudo password from 1Password.'}
            <button type="button" class="ml-1 text-accent hover:underline" onclick={forgetSaved} disabled={busy}>
              {source === 'remembered' ? 'Forget it' : 'Type it instead'}
            </button>
          </p>
        {/if}
      {/if}

      {#if error}
        <p class="rounded-lg bg-[color-mix(in_srgb,var(--status-crit)_12%,transparent)] px-3 py-2 text-sm text-status-crit" role="alert">{error}</p>
      {/if}

      <p class="text-xs text-faint">
        Only {count === 1 ? 'this action runs' : 'these actions run'} as root. The password goes to sudo over SSH and is never
        saved to disk.
      </p>

      <div class="flex flex-wrap justify-end gap-2 pt-1">
        {#if request.alternative}
          {@const alternative = request.alternative}
          <Button
            variant="ghost"
            disabled={busy}
            onclick={() => {
              close(true);
              alternative.onSelect();
            }}>{alternative.label}</Button
          >
        {/if}
        {#if failedOnly}
          <Button variant="primary" onclick={() => close(false)}>Close</Button>
        {:else}
          <Button variant="ghost" disabled={busy} onclick={() => close(true)}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? 'Working…' : 'Run with sudo'}</Button>
        {/if}
      </div>
    </form>
  </Modal>
{/if}
