import type { AiAutoApproveDto, AiCommandDto } from '$lib/bindings';

/** Auto-approve in the AI panel and Settings → AI (docs/concepts/ai-integration.md). */

export const AUTO_APPROVE_OPTIONS: { value: AiAutoApproveDto; label: string }[] = [
  { value: 'off', label: 'Ask for every command' },
  { value: 'readOnly', label: 'Run read-only commands' },
  { value: 'auto', label: 'Auto: AI checks the rest' }
];

/** The panel's chip: a short label, and what it means in the open list. */
export const AUTO_APPROVE_CHIP_OPTIONS: { value: AiAutoApproveDto; label: string; description: string }[] = [
  { value: 'off', label: 'Ask every time', description: 'Every command waits for your click.' },
  { value: 'readOnly', label: 'Read-only runs', description: 'Commands that only look run by themselves.' },
  { value: 'auto', label: 'Auto', description: 'Also small changes an AI check finds fit your request. Dangerous ones always ask.' }
];

export const AUTO_APPROVE_HINT: Record<AiAutoApproveDto, string> = {
  off: 'Every command waits for your click on Run.',
  readOnly:
    'Commands that only look (ls, cat, systemctl status, journalctl, df, docker ps, git log, …) run by themselves. Anything that changes something waits for your click.',
  auto:
    'Read-only commands run by themselves. For anything else, a second AI request checks whether it fits what you asked for and is small and easy to undo; only then it runs. That check never sees terminal output. Dangerous commands always wait for your click.'
};

/** Whether the panel may run `command` without a click under `mode`. The engine marks
 *  commands as it sees them; the mode is checked again here, so switching to a stricter
 *  mode stops what was approved under a looser one. */
export function mayRunAlone(command: Pick<AiCommandDto, 'state' | 'approval' | 'risk'>, mode: AiAutoApproveDto): boolean {
  if (command.state !== 'proposed' || command.risk === 'danger') return false;
  if (command.approval === 'readOnly') return mode === 'readOnly' || mode === 'auto';
  if (command.approval === 'reviewed') return mode === 'auto';
  return false;
}

/** The first command still waiting, in the order the AI proposed them: auto-approve
 *  goes one card at a time and stops at the first that needs a click. */
export function nextToRunAlone<T extends Pick<AiCommandDto, 'id' | 'state' | 'approval' | 'risk'>>(
  commands: T[],
  mode: AiAutoApproveDto,
  live: ReadonlySet<string>
): T | undefined {
  const first = commands.find((c) => c.state === 'proposed');
  return first && live.has(first.id) && mayRunAlone(first, mode) ? first : undefined;
}
