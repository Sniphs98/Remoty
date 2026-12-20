import type { AiProviderDto, AiSettingsDto } from '$lib/bindings';

/** The AI panel's model chip: which of the set-up providers answers, by a short name. */

const NAMES: Record<AiProviderDto, { name: string; via: string }> = {
  anthropic: { name: 'Claude', via: 'API key' },
  'claude-cli': { name: 'Claude', via: 'Subscription (Claude Code)' },
  openai: { name: 'OpenAI', via: 'API key' },
  'codex-cli': { name: 'ChatGPT', via: 'Subscription (Codex CLI)' },
  chatgpt: { name: 'ChatGPT', via: 'ChatGPT login (experimental)' }
};

const ORDER: AiProviderDto[] = ['anthropic', 'claude-cli', 'openai', 'codex-cli', 'chatgpt'];

/** `claude-opus-5-5` → `Opus 5.5`, `gpt-5.5` → `GPT-5.5`; anything else as written. */
export function modelName(model: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`;
  if (/^gpt-/i.test(model)) return `GPT-${model.slice(4)}`;
  return model;
}

export function providerLabel(id: AiProviderDto, settings: AiSettingsDto): string {
  const p = settings[id];
  const model = p?.model || p?.defaultModel || '';
  return model ? `${NAMES[id].name} · ${modelName(model)}` : NAMES[id].name;
}

/** The providers that are set up (a key, a 1Password reference, a sign-in, or a CLI
 *  path or model), and the current one in any case. */
export function providerOptions(settings: AiSettingsDto): { value: string; label: string; description: string }[] {
  return ORDER.filter((id) => {
    const p = settings[id];
    return id === settings.provider || Boolean(p && (p.hasKey || p.keyRef || p.path || ((id === 'claude-cli' || id === 'codex-cli') && p.model)));
  }).map((id) => ({ value: id, label: providerLabel(id, settings), description: NAMES[id].via }));
}
