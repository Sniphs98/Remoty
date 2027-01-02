import { describe, expect, it } from 'vitest';

import type { AiSettingsDto } from '$lib/bindings';
import { modelName, providerOptions } from './aiProviders';

const p = (o: Partial<AiSettingsDto['anthropic']> = {}) => ({ hasKey: false, defaultModel: '', ...o });

describe('modelName', () => {
  it('shortens the usual names', () => {
    expect(modelName('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelName('claude-sonnet-5')).toBe('Sonnet 5');
    expect(modelName('gpt-5.5')).toBe('GPT-5.5');
    expect(modelName('opus')).toBe('opus');
  });
});

describe('providerOptions', () => {
  it('lists what is set up, and the current provider in any case', () => {
    const settings: AiSettingsDto = {
      provider: 'claude-cli',
      replyToResult: true,
      maxOutputLines: 200,
      autoApprove: 'off',
      dictation: { engine: 'local', model: 'base', language: '', polish: true, vocabulary: '', voiceFilters: false },
      anthropic: p({ hasKey: true, defaultModel: 'claude-opus-5-5' }),
      openai: p({ defaultModel: 'gpt-5.5' }),
      'claude-cli': p(),
      'codex-cli': p(),
      chatgpt: p({ defaultModel: 'gpt-5.5' })
    };
    expect(providerOptions(settings).map((o) => [o.value, o.label])).toEqual([
      ['anthropic', 'Claude · Opus 5.5'],
      ['claude-cli', 'Claude']
    ]);
  });
});
