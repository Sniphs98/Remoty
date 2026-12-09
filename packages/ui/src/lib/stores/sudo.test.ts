import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';

import type { SudoResultDto } from '$lib/bindings';
import { askSudo, finishSudo, runSudoActions, sudoRequests, type SudoAction, type SudoActionState } from './sudo';

function action(results: SudoResultDto[], seen: (string | null)[] = []): SudoAction {
  return {
    action: 'x',
    run: async (password) => {
      seen.push(password);
      return results.shift() ?? { ok: true };
    }
  };
}

const waiting = (n: number): SudoActionState[] => Array.from({ length: n }, () => ({ status: 'waiting' as const }));

describe('runSudoActions', () => {
  it('runs every action and marks each', async () => {
    const seen: (string | null)[] = [];
    const out = await runSudoActions(
      [action([{ ok: true }], seen), action([{ ok: false, reason: 'failed', message: 'Directory not empty' }], seen), action([], seen)],
      waiting(3),
      'pw',
      false
    );
    expect(out.stop).toBeUndefined();
    expect(out.states).toEqual([{ status: 'done' }, { status: 'failed', message: 'Directory not empty' }, { status: 'done' }]);
    expect(seen).toEqual(['pw', 'pw', 'pw']);
  });

  it('stops at a password problem and leaves the rest waiting', async () => {
    const later: (string | null)[] = [];
    const out = await runSudoActions(
      [action([{ ok: true }]), action([{ ok: false, reason: 'badPassword', message: 'Wrong sudo password.' }]), action([], later)],
      waiting(3),
      'bad',
      true
    );
    expect(out.stop).toEqual({ reason: 'badPassword', message: 'Wrong sudo password.' });
    expect(out.states.map((s) => s.status)).toEqual(['done', 'waiting', 'waiting']);
    expect(later).toEqual([]);
  });

  it('skips what is already done on a second try', async () => {
    const first: (string | null)[] = [];
    const out = await runSudoActions([action([], first), action([])], [{ status: 'done' }, { status: 'waiting' }], null, false);
    expect(first).toEqual([]);
    expect(out.states.map((s) => s.status)).toEqual(['done', 'done']);
  });

  it('treats a thrown error as that action failing', async () => {
    const boom: SudoAction = { action: 'x', run: async () => Promise.reject(new Error('IPC gone')) };
    const out = await runSudoActions([boom], waiting(1), null, false);
    expect(out.states).toEqual([{ status: 'failed', message: 'IPC gone' }]);
  });
});

describe('askSudo', () => {
  it('queues prompts and resolves each when it is finished', async () => {
    const first = askSudo({ hostName: 'a', actions: [] });
    const second = askSudo({ hostName: 'b', actions: [] });
    const [a, b] = get(sudoRequests);
    expect([a.hostName, b.hostName]).toEqual(['a', 'b']);
    finishSudo(a.id, { states: [], canceled: true });
    expect(await first).toEqual({ states: [], canceled: true });
    expect(get(sudoRequests).map((r) => r.hostName)).toEqual(['b']);
    finishSudo(b.id, { states: [], canceled: false });
    expect((await second).canceled).toBe(false);
  });
});
