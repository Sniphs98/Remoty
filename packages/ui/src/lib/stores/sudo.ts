import { writable } from 'svelte/store';

import type { SudoResultDto } from '$lib/bindings';
import { sudoRun } from '$lib/ipc/commands';

// The app-wide "run this as root?" prompt. Any feature that hits a lack of rights on
// a host — the SFTP tab today, a context menu entry tomorrow — calls `askSudo` with
// the actions to retry; `components/SudoDialog.svelte` (mounted once, in AppShell)
// asks for the password and runs them. The password itself never lives here: it goes
// straight from the dialog to the backend, which can also remember it per host for
// 15 minutes, in memory only (electron ipc/sudo.ts).

/** One thing to run as root. `run` gets the typed password (null: let the backend
 *  pick — remembered, 1Password, or none) and whether to remember it. */
export interface SudoAction {
  /** What it does, in words: “Move “a.conf””. */
  action: string;
  /** Where (a folder, a service…) — shown small beside it. */
  where?: string;
  run: (password: string | null, remember: boolean) => Promise<SudoResultDto>;
}

export interface SudoPromptOptions {
  hostName: string;
  /** Dialog heading; defaults to “Permission denied”. */
  title?: string;
  /** The line under it; defaults to a sentence naming the host. */
  message?: string;
  actions: SudoAction[];
  /** An extra way out beside Cancel, e.g. the SFTP tab's “Open terminal”. */
  alternative?: { label: string; onSelect: () => void };
}

export type SudoActionState = { status: 'waiting' | 'done' | 'failed'; message?: string };

/** How a prompt ended: per action whether it ran, and whether the user canceled. */
export interface SudoOutcome {
  states: SudoActionState[];
  canceled: boolean;
}

export interface SudoRequest extends SudoPromptOptions {
  id: number;
  resolve: (outcome: SudoOutcome) => void;
}

const queue = writable<SudoRequest[]>([]);
let nextId = 1;

/** The prompts waiting to be shown; the dialog shows the first. */
export const sudoRequests = { subscribe: queue.subscribe };

/** Ask the user to run `actions` as root on a host. Resolves once the dialog closes —
 *  never rejects; a canceled prompt resolves with `canceled` and the actions not run. */
export function askSudo(options: SudoPromptOptions): Promise<SudoOutcome> {
  return new Promise((resolve) => {
    const id = nextId++;
    queue.update((q) => [...q, { ...options, id, resolve }]);
  });
}

/** Close the prompt `id` with `outcome` and show the next one. */
export function finishSudo(id: number, outcome: SudoOutcome): void {
  queue.update((q) => {
    const request = q.find((r) => r.id === id);
    request?.resolve(outcome);
    return q.filter((r) => r.id !== id);
  });
}

/** An action that runs a shell script as root on `hostName` — the building block for a
 *  feature without its own backend command. Values go in `args` (`"$1"`…), never into
 *  the script. */
export function scriptAction(hostName: string, action: string, script: string, args: string[] = [], where?: string): SudoAction {
  return { action, where, run: (password, remember) => sudoRun(hostName, script, args, password, remember) };
}

/** Why a run stopped early: sudo wants a (different) password, or won't let the user in
 *  at all. Either way the actions after it would fail the same. */
export type SudoStop = { reason: 'password' | 'badPassword' | 'notAllowed'; message: string };

/**
 * Runs the actions not done yet, in order, updating their states. A password problem
 * or a refusal stops the run (every later action would hit it too) and is returned;
 * an action that fails on its own is marked and the rest still run.
 */
export async function runSudoActions(
  actions: SudoAction[],
  states: SudoActionState[],
  password: string | null,
  remember: boolean,
  onProgress: (states: SudoActionState[]) => void = () => {}
): Promise<{ states: SudoActionState[]; stop?: SudoStop }> {
  let current = states.map((s) => ({ ...s }));
  for (let i = 0; i < actions.length; i++) {
    if (current[i].status === 'done') continue;
    let result: SudoResultDto;
    try {
      result = await actions[i].run(password, remember);
    } catch (e) {
      result = { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
    }
    if (!result.ok && result.reason !== 'failed') {
      return { states: current, stop: { reason: result.reason, message: result.message } };
    }
    current = current.map((s, j) =>
      j === i ? (result.ok ? { status: 'done' } : { status: 'failed', message: result.message }) : s
    );
    onProgress(current);
  }
  return { states: current };
}
