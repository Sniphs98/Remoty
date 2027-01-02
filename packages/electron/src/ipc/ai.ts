import { join } from 'node:path';
import { shell, type IpcMain } from 'electron';

import { anthropicBackend } from '../core/ai/anthropic.js';
import type { AiBackend } from '../core/ai/backend.js';
import { chatgptBackend } from '../core/ai/chatgpt.js';
import { ChatgptCredentials, loginWithBrowser } from '../core/ai/chatgptAuth.js';
import { claudeCliBackend, claudeCliStatus } from '../core/ai/claudeCli.js';
import type { CliStatus } from '../core/ai/cliProcess.js';
import { codexCliBackend, codexCliStatus } from '../core/ai/codexCli.js';
import { polishDictation } from '../core/ai/polish.js';
import { cleanKeywords, transcribeWithOpenAi } from '../core/ai/transcribe.js';
import { AiEngine, entryView, errorMessage, problemView, type EngineEvent, type EntryView, type ProblemView } from '../core/ai/engine.js';
import { openaiBackend } from '../core/ai/openai.js';
import { AiStore } from '../core/ai/store.js';
import { type AiProviderId, type AutoApproveMode, type Command, type CommandReport, type ProblemStatus, type ShellContext, usesApiKey } from '../core/ai/types.js';
import {
  AI_PROVIDERS,
  DEFAULT_MODELS,
  type AiSettings,
  type DictationSettings,
  dictationFrom,
  isAiProvider,
  isAutoApproveMode,
  loadAiSettings,
  modelFor,
  resolveAiKey,
  saveAiSettings
} from '../core/config/ai.js';
import { appConfigDir } from '../core/config/platform.js';
import { getSecretCipher } from '../core/config/secretCipher.js';
import { isSecretReference, normalizeReference } from '../core/secrets/onePassword.js';
import { toCommandError } from '../dto.js';
import type { GuiState } from '../state/guiState.js';

/**
 * The terminal's AI helper (docs/concepts/ai-integration.md): settings, the problems
 * kept in `ai.sqlite`, and their conversations. Answers stream to the renderer as
 * `ai-event`s. API keys never go to the renderer — only whether one is stored.
 */

export interface AiProviderSettingsDto {
  hasKey: boolean;
  keyRef?: string;
  model?: string;
  /** Empty: the CLI picks. */
  defaultModel: string;
  /** CLI providers: the configured path to the program. */
  path?: string;
  /** `chatgpt`: who is signed in (`hasKey` says whether anyone is). */
  account?: { email?: string; plan?: string };
}

export interface AiSettingsDto {
  provider: AiProviderId;
  replyToResult: boolean;
  maxOutputLines: number;
  autoApprove: AutoApproveMode;
  dictation: DictationSettings;
  anthropic: AiProviderSettingsDto;
  openai: AiProviderSettingsDto;
  'claude-cli': AiProviderSettingsDto;
  'codex-cli': AiProviderSettingsDto;
  chatgpt: AiProviderSettingsDto;
}

export interface AiProviderSettingsInputDto {
  /** A new key; omitted keeps the stored one. */
  key?: string;
  clearKey?: boolean;
  /** A 1Password reference to read the key from; '' means none. */
  keyRef?: string;
  /** '' means the default model. */
  model?: string;
  /** CLI providers: '' means find it on PATH. */
  path?: string;
}

export interface AiSettingsInputDto {
  provider: AiProviderId;
  replyToResult: boolean;
  maxOutputLines?: number;
  /** Omitted keeps the current mode. */
  autoApprove?: AutoApproveMode;
  /** Omitted keeps the current dictation settings. */
  dictation?: Partial<DictationSettings>;
  anthropic?: AiProviderSettingsInputDto;
  openai?: AiProviderSettingsInputDto;
  'claude-cli'?: AiProviderSettingsInputDto;
  'codex-cli'?: AiProviderSettingsInputDto;
  chatgpt?: AiProviderSettingsInputDto;
}

export type AiCliStatusDto = CliStatus;

export interface AiProblemDetailDto {
  problem: ProblemView;
  entries: EntryView[];
  commands: Command[];
  running: boolean;
}

/** Where the CLIs run: an empty directory of their own, so they find no project files,
 *  and their sessions for Remoty stay apart from the user's own. */
function cliWorkDir(): string {
  return join(appConfigDir(), 'ai-cli');
}

/** The ChatGPT sign-in (experimental), kept in `ai.toml`'s `[chatgpt]`. Saved with a
 *  fresh read, so it never overwrites a settings change made in between. */
const chatgptCredentials = new ChatgptCredentials({
  load: async () => (await loadAiSettings()).chatgpt.login,
  save: async (login) => {
    const current = await loadAiSettings();
    await saveAiSettings({ ...current, chatgpt: { ...current.chatgpt, login } });
  }
});
let chatgptLogin: AbortController | undefined;

const BACKENDS: Record<AiProviderId, AiBackend> = {
  anthropic: anthropicBackend,
  openai: openaiBackend,
  'claude-cli': claudeCliBackend(cliWorkDir),
  'codex-cli': codexCliBackend(cliWorkDir),
  chatgpt: chatgptBackend(chatgptCredentials)
};

let storePromise: Promise<AiStore> | undefined;
let opened: AiStore | undefined;
let engine: AiEngine | undefined;

function store(): Promise<AiStore> {
  storePromise ??= AiStore.open(join(appConfigDir(), 'ai.sqlite'), getSecretCipher()).then((s) => (opened = s));
  return storePromise;
}

/** Stops running answers and writes the database out, synchronously. Called on quit. */
export function closeAi(): void {
  engine?.cancelAll();
  try {
    opened?.flush();
  } catch {
    // Quitting anyway; at most the last few changes are lost.
  }
}

function settingsDto(s: AiSettings): AiSettingsDto {
  const provider = (id: AiProviderId): AiProviderSettingsDto => ({
    hasKey: Boolean(s[id].apiKey || s[id].login),
    keyRef: s[id].apiKeyRef,
    model: s[id].model,
    defaultModel: DEFAULT_MODELS[id],
    ...(s[id].path ? { path: s[id].path } : {}),
    ...(s[id].login ? { account: { email: s[id].login.email, plan: s[id].login.plan } } : {})
  });
  return {
    provider: s.provider,
    replyToResult: s.replyToResult,
    maxOutputLines: s.maxOutputLines,
    autoApprove: s.autoApprove,
    dictation: s.dictation,
    anthropic: provider('anthropic'),
    openai: provider('openai'),
    'claude-cli': provider('claude-cli'),
    'codex-cli': provider('codex-cli'),
    chatgpt: provider('chatgpt')
  };
}

export function applyProvider(current: AiSettings[AiProviderId], input: AiProviderSettingsInputDto | undefined): AiSettings[AiProviderId] {
  if (!input) return current;
  const keyRef = input.keyRef === undefined ? current.apiKeyRef : normalizeReference(input.keyRef) || undefined;
  if (keyRef && !isSecretReference(keyRef)) throw new Error('1Password reference must look like op://vault/item/field');
  return {
    // What this input does not set stays (the ChatGPT sign-in, above all).
    ...current,
    apiKey: input.clearKey ? undefined : input.key?.trim() || current.apiKey,
    apiKeyRef: keyRef,
    model: input.model === undefined ? current.model : input.model.trim() || undefined,
    path: input.path === undefined ? current.path : input.path.trim() || undefined
  };
}

/** Wraps a handler so its errors reach the renderer as messages. */
function handle<A extends unknown[], R>(fn: (...args: A) => Promise<R> | R): (_e: unknown, ...args: A) => Promise<R> {
  return async (_e, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      throw toCommandError(err);
    }
  };
}

export function registerAiIpc(ipcMain: IpcMain, state: GuiState): void {
  async function aiEngine(): Promise<AiEngine> {
    if (engine) return engine;
    const s = await store();
    engine ??= new AiEngine({
      store: s,
      settings: loadAiSettings,
      apiKey: resolveAiKey,
      backends: BACKENDS,
      secretsFor: (hostKey) => {
        const password = state.hostByName(hostKey)?.password;
        return password ? [password] : [];
      },
      emit: (event: EngineEvent) => state.emit('ai-event', event)
    });
    return engine;
  }

  ipcMain.handle('ai_settings', handle(async () => settingsDto(await loadAiSettings())));

  ipcMain.handle(
    'ai_save_settings',
    handle(async (input: AiSettingsInputDto) => {
      const current = await loadAiSettings();
      const lines = Number(input.maxOutputLines);
      await saveAiSettings({
        provider: isAiProvider(input.provider) ? input.provider : current.provider,
        replyToResult: Boolean(input.replyToResult),
        maxOutputLines: Number.isFinite(lines) && lines >= 20 ? Math.floor(lines) : current.maxOutputLines,
        autoApprove: isAutoApproveMode(input.autoApprove) ? input.autoApprove : current.autoApprove,
        dictation: input.dictation ? dictationFrom(input.dictation, current.dictation) : current.dictation,
        ...(Object.fromEntries(AI_PROVIDERS.map((id) => [id, applyProvider(current[id], input[id])])) as Pick<AiSettings, AiProviderId>)
      });
      // Open AI panels follow what Settings chose.
      state.emit('ai-event', {
        type: 'settings',
        autoApprove: isAutoApproveMode(input.autoApprove) ? input.autoApprove : current.autoApprove,
        provider: isAiProvider(input.provider) ? input.provider : current.provider
      } satisfies EngineEvent);
    })
  );

  // Dictation with OpenAI's speech-to-text: the AI panel's recording in, text out. The
  // key stays in this process.
  ipcMain.handle(
    'ai_transcribe',
    handle(async (audio: Uint8Array, mimeType: string, language: string, context?: string, keywords?: string[]) => {
      if (!(audio instanceof Uint8Array)) throw new Error('no recording');
      const settings = await loadAiSettings();
      const key = await resolveAiKey(settings, 'openai').catch(() => {
        throw new Error('dictation with OpenAI needs an OpenAI API key — add one in Settings → AI');
      });
      try {
        return await transcribeWithOpenAi(key, audio, String(mimeType ?? ''), typeof language === 'string' ? language : '', typeof context === 'string' ? context : '', cleanKeywords(keywords));
      } catch (err) {
        throw new Error(errorMessage(err));
      }
    })
  );

  // Dictation clean-up: the chat's own AI fixes what speech recognition misheard, with
  // what the chat is about as context. The text goes to the same provider as the chat.
  let polishing: AbortController | undefined;
  ipcMain.handle(
    'ai_polish_dictation',
    handle(async (text: string, context: string, terms?: string[]) => {
      if (typeof text !== 'string' || !text.trim()) return '';
      polishing?.abort();
      const controller = new AbortController();
      polishing = controller;
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        const settings = await loadAiSettings();
        const id = settings.provider;
        const apiKey = usesApiKey(id) ? await resolveAiKey(settings, id) : '';
        return await polishDictation(
          BACKENDS[id],
          { apiKey, model: modelFor(settings, id), signal: controller.signal, ...(settings[id].path ? { cliPath: settings[id].path } : {}) },
          text,
          typeof context === 'string' ? context : '',
          cleanKeywords(terms)
        );
      } catch (err) {
        throw new Error(errorMessage(err));
      } finally {
        clearTimeout(timer);
        if (polishing === controller) polishing = undefined;
      }
    })
  );

  // The AI panel's own switch for auto-approve; changes nothing else.
  ipcMain.handle(
    'ai_set_auto_approve',
    handle(async (mode: AutoApproveMode) => {
      if (!isAutoApproveMode(mode)) throw new Error('unknown auto-approve mode');
      const current = await loadAiSettings();
      await saveAiSettings({ ...current, autoApprove: mode });
      state.emit('ai-event', { type: 'settings', autoApprove: mode } satisfies EngineEvent);
    })
  );

  // The AI panel's model chip; changes nothing else.
  ipcMain.handle(
    'ai_set_provider',
    handle(async (provider: AiProviderId) => {
      if (!isAiProvider(provider)) throw new Error('unknown AI provider');
      const current = await loadAiSettings();
      await saveAiSettings({ ...current, provider });
      state.emit('ai-event', { type: 'settings', provider } satisfies EngineEvent);
    })
  );

  // Checks the key against the provider and that the model exists (for a CLI: that it
  // is installed and signed in); returns the model.
  ipcMain.handle(
    'ai_test',
    handle(async (provider?: AiProviderId) => {
      const settings = await loadAiSettings();
      const id = isAiProvider(provider) ? provider : settings.provider;
      const model = modelFor(settings, id);
      try {
        if (usesApiKey(id)) await BACKENDS[id].check(await resolveAiKey(settings, id), model);
        else await BACKENDS[id].check('', model, settings[id].path);
      } catch (err) {
        throw new Error(errorMessage(err));
      }
      return model || 'the CLI\'s default model';
    })
  );

  // ChatGPT sign-in (experimental): opens the browser at OpenAI's sign-in page and
  // resolves with who signed in, once the browser comes back.
  ipcMain.handle(
    'ai_chatgpt_login',
    handle(async () => {
      chatgptLogin?.abort();
      const controller = new AbortController();
      chatgptLogin = controller;
      try {
        const tokens = await loginWithBrowser({ open: (url) => shell.openExternal(url), signal: controller.signal });
        const account = await chatgptCredentials.signIn(tokens);
        return { email: account.email, plan: account.plan };
      } finally {
        if (chatgptLogin === controller) chatgptLogin = undefined;
      }
    })
  );
  ipcMain.handle('ai_chatgpt_cancel_login', handle(async () => chatgptLogin?.abort()));
  ipcMain.handle('ai_chatgpt_logout', handle(async () => chatgptCredentials.signOut()));

  // Whether a CLI provider is installed and signed in, without asking a model anything.
  ipcMain.handle(
    'ai_cli_status',
    handle(async (provider: AiProviderId): Promise<AiCliStatusDto> => {
      const settings = await loadAiSettings();
      if (provider === 'claude-cli') return claudeCliStatus(settings['claude-cli'].path);
      if (provider === 'codex-cli') return codexCliStatus(settings['codex-cli'].path);
      throw new Error('not a CLI provider');
    })
  );

  ipcMain.handle('ai_problems', handle(async (hostKey?: string) => (await store()).problems(hostKey).map(problemView)));

  ipcMain.handle(
    'ai_problem',
    handle(async (id: string): Promise<AiProblemDetailDto> => {
      const s = await store();
      const problem = s.problem(id);
      if (!problem) throw new Error('That problem no longer exists.');
      return {
        problem: problemView(problem),
        entries: s.entries(id).map(entryView),
        commands: s.commands(id),
        running: (await aiEngine()).isRunning(id)
      };
    })
  );

  ipcMain.handle(
    'ai_problem_create',
    handle(async (hostKey: string, shell: ShellContext) => problemView((await aiEngine()).createProblem(hostKey, shell)))
  );

  ipcMain.handle(
    'ai_problem_update',
    handle(async (id: string, patch: { title?: string; status?: ProblemStatus }) => {
      const s = await store();
      const title = patch.title?.trim();
      s.updateProblem(id, {
        ...(title ? { title } : {}),
        ...(patch.status === 'open' || patch.status === 'solved' ? { status: patch.status } : {})
      });
      const problem = s.problem(id);
      if (problem) state.emit('ai-event', { type: 'problem', problem: problemView(problem) } satisfies EngineEvent);
    })
  );

  ipcMain.handle(
    'ai_problem_delete',
    handle(async (id: string) => {
      (await aiEngine()).cancel(id);
      (await store()).deleteProblem(id);
    })
  );

  ipcMain.handle(
    'ai_send',
    handle(async (id: string, input: { text: string; context?: string; sessionKey?: string }) => (await aiEngine()).send(id, input))
  );

  ipcMain.handle(
    'ai_report',
    handle(async (id: string, commandId: string, report: CommandReport) =>
      (await aiEngine()).report(id, commandId, {
        state: report.state === 'ran' ? 'ran' : 'skipped',
        output: typeof report.output === 'string' ? report.output : undefined,
        note: typeof report.note === 'string' ? report.note : undefined
      })
    )
  );

  ipcMain.handle('ai_continue', handle(async (id: string) => (await aiEngine()).continue(id)));
  ipcMain.handle('ai_cancel', handle(async (id: string) => (await aiEngine()).cancel(id)));
}
