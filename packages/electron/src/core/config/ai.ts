import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'smol-toml';

import type { ChatgptLogin } from '../ai/chatgptAuth.js';
import { AUTO_APPROVE_MODES, type AiProviderId, type AutoApproveMode } from '../ai/types.js';
import { readSecretCached } from '../secrets/onePassword.js';
import { appConfigDir } from './platform.js';
import { getSecretCipher } from './secretCipher.js';
import { decryptSecret, encryptSecret } from './secretField.js';

/**
 * `ai.toml`: which AI provider the terminal's AI helper uses and how it signs in — per
 * API provider, an API key kept here (encrypted the same way as host passwords) or a
 * 1Password reference read when needed; the reference wins when both are set. The CLI
 * providers sign in on their own (`claude auth login`, `codex login`); here they only
 * have an optional path to the program.
 */

export const AI_PROVIDERS: readonly AiProviderId[] = ['anthropic', 'openai', 'claude-cli', 'codex-cli', 'chatgpt'];

/** Empty: the CLI's own default, which follows the user's plan. */
export const DEFAULT_MODELS: Record<AiProviderId, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-5.5',
  'claude-cli': '',
  'codex-cli': '',
  chatgpt: 'gpt-5.5'
};

export interface AiProviderSettings {
  apiKey?: string;
  apiKeyRef?: string;
  /** Empty means `DEFAULT_MODELS[provider]`. */
  model?: string;
  /** CLI providers: where the program is, when it is not on PATH. */
  path?: string;
  /** `chatgpt`: the sign-in (its refresh token kept encrypted). */
  login?: ChatgptLogin;
}

/** Speech-to-text in the AI panel's message box: which Whisper model runs on this
 *  computer (bigger understands better but loads slower), and the spoken language —
 *  empty means the system's language (Transformers.js can't detect it). `auto` picks
 *  large-v3-turbo where a graphics card runs it, else small; `turbo-de` is
 *  large-v3-turbo fine-tuned on German. */
export const DICTATION_MODELS = ['auto', 'tiny', 'base', 'small', 'turbo', 'turbo-de'] as const;
export type DictationModel = (typeof DICTATION_MODELS)[number];

/** Where speech becomes text: Whisper on this computer, TinyASR on this computer (live
 *  while speaking, small models), or OpenAI's API (better, but the recording leaves the
 *  computer and needs an OpenAI API key). */
export const DICTATION_ENGINES = ['local', 'tinyasr', 'openai'] as const;
export type DictationEngine = (typeof DICTATION_ENGINES)[number];

export interface DictationSettings {
  engine: DictationEngine;
  model: DictationModel;
   /** ISO 639-1 code, e.g. `de`; empty means the system's language. */
  language: string;
  /** After recognition, the chat's AI fixes misheard terms and punctuation (`polish.ts`). */
  polish: boolean;
  /** The user's own words (names, hosts, services), one per line or comma-separated: a
   *  hint for every recognizer and for the clean-up, so they come out spelled right. */
  vocabulary: string;
  /** The microphone's call filters (noise suppression, echo cancellation, automatic
   *  gain). Off by default: they are made for calls and can clip syllables. */
  voiceFilters: boolean;
}

/** At most this many characters of vocabulary. */
export const MAX_VOCABULARY = 2000;

export const DEFAULT_DICTATION: DictationSettings = { engine: 'local', model: 'auto', language: '', polish: true, vocabulary: '', voiceFilters: false };

export function isDictationModel(value: unknown): value is DictationModel {
  return DICTATION_MODELS.includes(value as DictationModel);
}

export function dictationFrom(raw: unknown, fallback: DictationSettings = DEFAULT_DICTATION): DictationSettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const r = raw as Record<string, unknown>;
  return {
    engine: DICTATION_ENGINES.includes(r.engine as DictationEngine) ? (r.engine as DictationEngine) : fallback.engine,
    model: isDictationModel(r.model) ? r.model : fallback.model,
    language: typeof r.language === 'string' && /^[a-z]{2,3}$|^$/.test(r.language.trim()) ? r.language.trim() : fallback.language,
    polish: typeof r.polish === 'boolean' ? r.polish : fallback.polish,
    vocabulary: typeof r.vocabulary === 'string' ? r.vocabulary.slice(0, MAX_VOCABULARY) : fallback.vocabulary,
    voiceFilters: typeof r.voiceFilters === 'boolean' ? r.voiceFilters : fallback.voiceFilters
  };
}

export interface AiSettings {
  provider: AiProviderId;
  /** After a proposed command ran, send its output to the model straight away. */
  replyToResult: boolean;
  /** Per command: longer output keeps its first and last lines. */
  maxOutputLines: number;
  /** Which proposed commands run without a click (`AutoApproveMode`). */
  autoApprove: AutoApproveMode;
  dictation: DictationSettings;
  anthropic: AiProviderSettings;
  openai: AiProviderSettings;
  'claude-cli': AiProviderSettings;
  'codex-cli': AiProviderSettings;
  chatgpt: AiProviderSettings;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'anthropic',
  replyToResult: true,
  maxOutputLines: 200,
  autoApprove: 'off',
  dictation: { ...DEFAULT_DICTATION },
  anthropic: {},
  openai: {},
  'claude-cli': {},
  'codex-cli': {},
  chatgpt: {}
};

function path(): string {
  return join(appConfigDir(), 'ai.toml');
}

function providerFrom(raw: unknown): AiProviderSettings {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const cipher = getSecretCipher();
  return {
    apiKey: typeof r.apiKey === 'string' ? decryptSecret(r.apiKey, cipher) : undefined,
    apiKeyRef: typeof r.apiKeyRef === 'string' && r.apiKeyRef.trim() ? r.apiKeyRef : undefined,
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : undefined,
    path: typeof r.path === 'string' && r.path.trim() ? r.path.trim() : undefined,
    login: loginFrom(r.login)
  };
}

function loginFrom(raw: unknown): ChatgptLogin | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const refreshToken = typeof r.refreshToken === 'string' ? decryptSecret(r.refreshToken, getSecretCipher()) : undefined;
  if (!refreshToken || typeof r.accountId !== 'string' || !r.accountId) return undefined;
  return {
    refreshToken,
    accountId: r.accountId,
    ...(typeof r.email === 'string' ? { email: r.email } : {}),
    ...(typeof r.plan === 'string' ? { plan: r.plan } : {})
  };
}

function providerTo(s: AiProviderSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.apiKey) out.apiKey = encryptSecret(s.apiKey, getSecretCipher());
  if (s.apiKeyRef) out.apiKeyRef = s.apiKeyRef;
  if (s.model) out.model = s.model;
  if (s.path) out.path = s.path;
  if (s.login) {
    out.login = {
      refreshToken: encryptSecret(s.login.refreshToken, getSecretCipher()),
      accountId: s.login.accountId,
      ...(s.login.email ? { email: s.login.email } : {}),
      ...(s.login.plan ? { plan: s.login.plan } : {})
    };
  }
  return out;
}

export function isAutoApproveMode(value: unknown): value is AutoApproveMode {
  return AUTO_APPROVE_MODES.includes(value as AutoApproveMode);
}

export function isAiProvider(value: unknown): value is AiProviderId {
  return AI_PROVIDERS.includes(value as AiProviderId);
}

export async function loadAiSettings(): Promise<AiSettings> {
  if (!existsSync(path())) return structuredClone(DEFAULT_AI_SETTINGS);
  const raw = parse(await readFile(path(), 'utf-8')) as Record<string, unknown>;
  const lines = Number(raw.maxOutputLines);
  return {
    provider: isAiProvider(raw.provider) ? raw.provider : DEFAULT_AI_SETTINGS.provider,
    replyToResult: typeof raw.replyToResult === 'boolean' ? raw.replyToResult : DEFAULT_AI_SETTINGS.replyToResult,
    maxOutputLines: Number.isFinite(lines) && lines >= 20 ? Math.floor(lines) : DEFAULT_AI_SETTINGS.maxOutputLines,
    autoApprove: isAutoApproveMode(raw.autoApprove) ? raw.autoApprove : DEFAULT_AI_SETTINGS.autoApprove,
    dictation: dictationFrom(raw.dictation),
    anthropic: providerFrom(raw.anthropic),
    openai: providerFrom(raw.openai),
    'claude-cli': providerFrom(raw['claude-cli']),
    'codex-cli': providerFrom(raw['codex-cli']),
    chatgpt: providerFrom(raw.chatgpt)
  };
}

export async function saveAiSettings(settings: AiSettings): Promise<void> {
  await mkdir(appConfigDir(), { recursive: true });
  const out = {
    provider: settings.provider,
    replyToResult: settings.replyToResult,
    maxOutputLines: settings.maxOutputLines,
    autoApprove: settings.autoApprove,
    dictation: { ...settings.dictation },
    anthropic: providerTo(settings.anthropic),
    openai: providerTo(settings.openai),
    'claude-cli': providerTo(settings['claude-cli']),
    'codex-cli': providerTo(settings['codex-cli']),
    chatgpt: providerTo(settings.chatgpt)
  };
  const tmp = `${path()}.tmp`;
  await writeFile(tmp, stringify(out), 'utf-8');
  try {
    await rename(tmp, path());
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  if (process.platform !== 'win32') await chmod(path(), 0o600).catch(() => {});
}

export function modelFor(settings: AiSettings, provider: AiProviderId = settings.provider): string {
  return settings[provider].model || DEFAULT_MODELS[provider];
}

export const PROVIDER_NAMES: Record<AiProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'claude-cli': 'Claude Code',
  'codex-cli': 'Codex',
  chatgpt: 'ChatGPT'
};

/** The provider's API key, from 1Password or as stored. */
export async function resolveAiKey(settings: AiSettings, provider: AiProviderId = settings.provider): Promise<string> {
  const s = settings[provider];
  if (s.apiKeyRef) return readSecretCached(s.apiKeyRef);
  if (s.apiKey) return s.apiKey;
  throw new Error(`no ${PROVIDER_NAMES[provider]} API key yet — add one in Settings → AI`);
}
